'use client';

import React, { createContext, useContext, useEffect, useState, useCallback, ReactNode } from 'react';
import { useRouter, usePathname } from 'next/navigation';
import type { Session } from '@supabase/supabase-js';
import type { User as AppUser, RolePermissions } from '@/lib/types';
import { supabase, setModoBloqueo, cabeceraImpersonacionHorneada } from '@/lib/supabase/client';
import { motivoDeBloqueo } from '@/lib/bloqueo';
import {
  DEFAULT_ADMIN_PERMISSIONS, DEFAULT_CASHIER_PERMISSIONS,
  MANAGEMENT_PERMISSIONS, unionPermissions,
} from '@/lib/permissions';
import { resetCartStore } from '@/context/cart-provider';
import { AppSkeleton } from '@/components/ui/app-skeleton';
import { CreateCompanyScreen } from '@/components/auth/create-company-screen';
import { BranchSelector } from '@/components/auth/branch-selector';
import { SuspendedScreen } from '@/components/auth/suspended-screen';
import { BranchInactiveScreen } from '@/components/auth/branch-inactive-screen';

interface AuthContextType {
  appUser: AppUser | null;
  loading: boolean;
  signIn: (email: string, pass: string) => Promise<void>;
  signUp: (name: string, email: string, pass: string, businessName: string) => Promise<{ needsConfirmation: boolean }>;
  signOut: () => Promise<void>;
  setImpersonatedCompany: (companyId: string | null, companyName: string | null, branch?: { id: string; name: string }) => void;
  setActiveBranch: (branchId: string, branchName: string) => void;
  setInventoryView: (view: 'list' | 'grid') => void;
  refreshProfile: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);
// /mi-prestamo es el portal público de clientes finales (cédula + PIN, sin
// Supabase Auth de por medio) — debe quedar fuera del guard de sesión igual
// que /login. /seguimiento es la página pública de un caso del taller (el
// cliente la abre desde WhatsApp con el código del caso).
// Las de SIN_REBOTE son del cliente final y se ven también con la sesión
// abierta: quien trabaja en el negocio las abre para ver lo que verá el cliente.
const SIN_REBOTE = ['/seguimiento', '/mesa', '/reservar'];
const publicRoutes = ['/login', '/reset-password', '/mi-prestamo', ...SIN_REBOTE];

function persistLocal(user: AppUser) {
  localStorage.setItem('userRole', user.role);
  localStorage.setItem('userBranch', user.branch);
  localStorage.setItem('userName', user.name);
  localStorage.setItem('userEmail', user.email);
  if (user.companyId) localStorage.setItem('userCompany', user.companyId);
  if (user.companyStatus) localStorage.setItem('userCompanyStatus', user.companyStatus);
  if (user.activeBranchId) localStorage.setItem('userBranchId', user.activeBranchId);
  if (user.impersonatedCompanyId) {
    localStorage.setItem('userImpersonatedCompany', user.impersonatedCompanyId);
    localStorage.setItem('userImpersonatedCompanyName', user.impersonatedCompanyName ?? '');
  }
}
function clearLocal() {
  ['userRole', 'userBranch', 'userName', 'userEmail', 'userCompany', 'userCompanyStatus', 'userBranchId', 'userImpersonatedCompany', 'userImpersonatedCompanyName'].forEach((k) => localStorage.removeItem(k));
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [appUser, setAppUser] = useState<AppUser | null>(null);
  const [needsCompany, setNeedsCompany] = useState(false);
  const [needsBranchSelection, setNeedsBranchSelection] = useState(false);
  const [noActiveBranches, setNoActiveBranches] = useState(false);
  const [loading, setLoading] = useState(true);
  const router = useRouter();
  const pathname = usePathname();

  const loadProfile = useCallback(async (userId: string, fallbackEmail?: string) => {
    // También traemos profile_branches y profile_roles para gerentes multi-sucursal
    const { data, error } = await supabase
      .from('profiles')
      .select(`
        id, name, email, role, is_super_admin, company_id, pos_inventory_view,
        companies!profiles_company_id_fkey(status, demo_expires_at, trial_ends_at, paid_until, max_users),
        branches!profiles_branch_id_fkey(id, name, is_active),
        profile_branches(branch_id, branches(id, name, is_active), roles(id, name, permissions)),
        profile_roles(roles(id, name, description, permissions)),
        profile_companies(role, es_dueno, companies(id, name, status, is_demo))
      `)
      .eq('id', userId)
      .maybeSingle();

    if (error || !data) {
      // Sin perfil no hay app: cerrar la sesión (diferido, nunca en el flujo
      // de un callback de auth) para caer en /login, en vez de dejar el
      // skeleton infinito de `session && !appUser`.
      console.error('No se pudo cargar el perfil:', error?.message ?? 'perfil no encontrado');
      setAppUser(null);
      setTimeout(() => { supabase.auth.signOut({ scope: 'local' }); }, 0);
      return;
    }

    if (data) {
      const companyList = ((data as any).profile_companies ?? [])
        .filter((pc: any) => pc.companies)
        .map((pc: any) => ({
          id: pc.companies.id,
          name: pc.companies.name,
          status: pc.companies.status,
          isDemo: pc.companies.is_demo ?? false,
          role: (pc.role === 'admin' ? 'admin' : 'cashier') as 'admin' | 'cashier'
        }));

      // El super admin no necesita empresa: se queda sin ella si elimina la suya.
      setNeedsCompany(!data.is_super_admin && !data.company_id && companyList.length === 0);
      
      // Construir la lista de sucursales a las que pertenece. Las sucursales
      // desactivadas se excluyen: no se pueden seleccionar ni operar desde ellas.
      const allBranches: {id: string, name: string, isActive: boolean}[] = [];
      const mainBranch = Array.isArray((data as any).branches) ? (data as any).branches[0] : (data as any).branches;
      if (mainBranch) allBranches.push({ id: mainBranch.id, name: mainBranch.name, isActive: mainBranch.is_active !== false });

      if (data.profile_branches && Array.isArray(data.profile_branches)) {
        data.profile_branches.forEach((pb: any) => {
          if (pb.branches && !allBranches.find(b => b.id === pb.branches.id)) {
            allBranches.push({ id: pb.branches.id, name: pb.branches.name, isActive: pb.branches.is_active !== false });
          }
        });
      }

      const savedImpersonatedId = localStorage.getItem('userImpersonatedCompany');

      // Un admin de la empresa activa (o un super admin impersonando una)
      // puede operar desde CUALQUIER sucursal de esa empresa (RLS ya le da
      // acceso total a sus datos): el selector debe ofrecer todas, no solo
      // las asignadas en profile_branches — clave al entrar a otra empresa
      // donde no tiene asignaciones. Cajeros y gerentes siguen limitados a
      // sus sucursales asignadas.
      const branchCompanyId = data.is_super_admin
        ? (savedImpersonatedId || null)
        : (data.company_id && data.role === 'admin' ? data.company_id : null);
      if (branchCompanyId) {
        const { data: companyBranches } = await supabase
          .from('branches')
          .select('id, name, is_active')
          .eq('company_id', branchCompanyId)
          .order('name');
        if (companyBranches && companyBranches.length > 0) {
          allBranches.length = 0;
          companyBranches.forEach((b: any) => {
            allBranches.push({ id: b.id, name: b.name, isActive: b.is_active !== false });
          });
        }
      }

      const branchList = allBranches.filter(b => b.isActive).map(b => ({ id: b.id, name: b.name }));

      // Multi-empresa sin empresa elegida aún ("lobby"): va directo a Mis
      // Empresas; ni el selector de sucursal ni el bloqueo por sucursales
      // inactivas de la empresa activa VIEJA deben interponerse.
      const isMultiCompanyLobby = !data.is_super_admin && companyList.length > 1 && !savedImpersonatedId;

      // Tenía sucursal(es) asignadas pero TODAS están desactivadas: bloquear el
      // acceso (igual que una empresa suspendida), salvo super admin o lobby.
      setNoActiveBranches(allBranches.length > 0 && branchList.length === 0 && !isMultiCompanyLobby);

      const customRoles = (data.profile_roles ?? [])
        .map((pr: any) => pr.roles)
        .filter(Boolean)
        .map((r: any) => ({ id: r.id, name: r.name, description: r.description ?? '', permissions: r.permissions ?? {} }));

      // Permisos POR SUCURSAL: lo que alguien puede hacer lo decide el rol que
      // tiene EN esa sucursal (profile_branches.role_id). Se arma el mapa entero
      // aquí, con los datos que ya vienen en la misma consulta, para que cambiar
      // de sucursal no cueste otra ida a la base.
      const branchPermissions: Record<string, RolePermissions> = {};
      const branchRoleNames: Record<string, string> = {};
      for (const pb of (data.profile_branches ?? []) as any[]) {
        const bId = pb.branch_id ?? pb.branches?.id;
        if (!bId) continue;
        // Sin rol en la fila (dato viejo) se cae a Cajero, que es lo que hace el
        // trigger en la base: nadie se queda sin poder trabajar.
        branchPermissions[bId] = pb.roles?.permissions ?? DEFAULT_CASHIER_PERMISSIONS;
        branchRoleNames[bId] = pb.roles?.name ?? 'Cajero';
      }

      // Administrar la empresa NO es de la sucursal: viene de ser admin en
      // profile_companies. Por eso se suma aparte a lo que dé el rol de sucursal.
      const membresia = (data.profile_companies ?? [])
        .find((pc: any) => pc.companies?.id === data.company_id);
      const rolEnLaEmpresa = membresia?.role ?? data.role;
      const esAdminDeEmpresa = !data.is_super_admin && rolEnLaEmpresa === 'admin';

      const permisosDeSucursal = (branchId?: string): RolePermissions | undefined => {
        if (data.is_super_admin) return undefined;
        // Ojo con `branchId && ...`: si el id llega vacío devuelve "" y el ?? no lo
        // atrapa, dejando al usuario sin permisos. Por eso el ternario.
        const propios: RolePermissions = (branchId ? branchPermissions[branchId] : undefined)
          // Sin sucursal asignada solo quedan las secciones de gestión (si las tiene).
          ?? (esAdminDeEmpresa ? {} : DEFAULT_CASHIER_PERMISSIONS);
        return esAdminDeEmpresa
          ? unionPermissions([{ permissions: propios }, { permissions: MANAGEMENT_PERMISSIONS }])
          : propios;
      };

      // Si ya había una sucursal activa seleccionada previamente en esta sesión, mantenerla
      const savedBranchId = localStorage.getItem('userBranchId');
      const savedImpersonatedName = localStorage.getItem('userImpersonatedCompanyName');

      // El carrito del POS vive en localStorage sin distinguir empresa: si la
      // empresa activa cambió desde la última vez (login como otra empresa,
      // cambio de impersonación, o sesión vieja de otra empresa en este
      // navegador), hay que vaciarlo para que no se filtre entre empresas.
      const effectiveCompanyId = savedImpersonatedId || data.company_id || null;
      const lastCartCompanyId = localStorage.getItem('cartCompanyId');
      if (effectiveCompanyId && effectiveCompanyId !== lastCartCompanyId) {
        resetCartStore();
        localStorage.setItem('cartCompanyId', effectiveCompanyId);
      } else if (!effectiveCompanyId && lastCartCompanyId) {
        localStorage.removeItem('cartCompanyId');
      }

      let activeBranch = branchList.length > 0 ? branchList[0] : { id: '', name: '' };
      let requireSelection = false;

      // El super admin en la plataforma (sin estar dentro de una empresa) no
      // opera ninguna sucursal. Si su propia empresa tiene varias y está
      // asignado a ellas, el selector le salía igual al entrar al panel.
      const enPlataforma = !!data.is_super_admin && !savedImpersonatedId;

      if (isMultiCompanyLobby || enPlataforma) {
        // Sin selector de sucursal en el lobby: la sucursal se elige al ENTRAR
        // a una empresa, no antes de decidir a cuál entrar.
      } else if (branchList.length > 1) {
        // Quien alcanza más de una sucursal elige al entrar, sea cual sea su
        // rol. Antes esto solo se le pedía a administradores y gerentes: un
        // cajero de dos sucursales caía en la última que hubiera usado y podía
        // ponerse a vender desde la sucursal equivocada sin enterarse.
        const sessionSelected = sessionStorage.getItem('branchSelectedThisSession');
        if (sessionSelected !== 'true') {
          requireSelection = true;
        } else if (savedBranchId && branchList.find(b => b.id === savedBranchId)) {
          const found = branchList.find(b => b.id === savedBranchId);
          if (found) activeBranch = found;
        }
      } else if (savedBranchId && branchList.find(b => b.id === savedBranchId)) {
        const found = branchList.find(b => b.id === savedBranchId);
        if (found) activeBranch = found;
      }

      setNeedsBranchSelection(requireSelection);

      const compStatus = (data as any).companies?.status;
      const demoExpiresAt = (data as any).companies?.demo_expires_at ?? undefined;
      const trialEndsAt = (data as any).companies?.trial_ends_at ?? undefined;
      const paidUntil = (data as any).companies?.paid_until ?? undefined;
      // Los cupos tienen que ser los de la empresa y la sucursal donde se está
      // trabajando AHORA. Antes salía del embed de profiles.company_id, o sea de
      // la empresa propia: un super admin dentro de otra empresa veía el cupo de
      // SU empresa demo (2) mientras administraba una de 15, y la pantalla de
      // usuarios comparaba los usuarios de la sucursal contra ese 2.
      const empresaActiva = savedImpersonatedId || data.company_id;
      let maxUsers: number | null = null;
      let soloVentas = false;
      // El bloqueo también se decide con la empresa en la que se opera: un
      // dueño con varias empresas puede tener una al día y otra vencida.
      let estadoActiva: string | undefined = compStatus;
      let finPruebaActiva: string | undefined = trialEndsAt;
      let nombreActiva: string | undefined;
      let motivoSuspension: string | null = null;
      let suspendidaDesde: string | null = null;
      if (empresaActiva) {
        const { data: comp } = await supabase
          .from('companies')
          .select('name, max_users, solo_ventas, status, trial_ends_at, suspension_reason, suspended_at')
          .eq('id', empresaActiva).maybeSingle();
        maxUsers = (comp as any)?.max_users ?? null;
        soloVentas = !!(comp as any)?.solo_ventas;
        if (comp) {
          estadoActiva = (comp as any).status ?? undefined;
          finPruebaActiva = (comp as any).trial_ends_at ?? undefined;
          nombreActiva = (comp as any).name ?? undefined;
          motivoSuspension = (comp as any).suspension_reason ?? null;
          suspendidaDesde = (comp as any).suspended_at ?? null;
        }
      }

      // El cupo de TODAS las sucursales accesibles, en una sola consulta, para que
      // cambiar de sucursal no tenga que volver a la base.
      const branchMaxUsersById: Record<string, number | null> = {};
      const idsSucursales = branchList.map((b) => b.id).filter(Boolean);
      if (idsSucursales.length > 0) {
        const { data: sucs } = await supabase
          .from('branches').select('id, max_users').in('id', idsSucursales);
        for (const s of (sucs ?? []) as any[]) branchMaxUsersById[s.id] = s.max_users ?? null;
      }
      // Solo facturación: si la prueba venció, o si el super admin la pasó a
      // "solo ventas" desde Cobros por atraso (una empresa activa atrasada NO
      // se bloquea sola). El super admin nunca queda bloqueado.
      const bloqueo = motivoDeBloqueo({
        esSuperAdmin: !!data.is_super_admin,
        estado: estadoActiva,
        finPrueba: finPruebaActiva,
        soloVentas,
      });
      // Activa/desactiva el bloqueo central de escrituras en el cliente Supabase.
      setModoBloqueo(bloqueo);

      const user: AppUser = {
        id: data.id,
        name: data.name ?? 'Usuario',
        email: data.email ?? fallbackEmail ?? '',
        role: data.is_super_admin ? 'admin' : (data.role as AppUser['role']),
        branch: activeBranch.name,
        activeBranchId: activeBranch.id,
        branches: branchList,
        companyId: data.company_id,
        // El de la empresa en la que se opera (la elegida o la impersonada).
        companyStatus: (estadoActiva ?? compStatus) as AppUser['companyStatus'],
        companyName: nombreActiva,
        companySuspensionReason: motivoSuspension,
        companySuspendedAt: suspendidaDesde,
        companyDemoExpiresAt: demoExpiresAt,
        companyTrialEndsAt: trialEndsAt,
        companyPaidUntil: paidUntil,
        bloqueo,
        // Quien ve el aviso de cuotas y reporta el pago: el admin de la empresa,
        // o el super admin mientras está dentro de una.
        isCompanyAdmin: esAdminDeEmpresa || (!!data.is_super_admin && !!savedImpersonatedId),
        // El dueño del negocio (lo marca el super admin): el único que ve el
        // aviso de cuotas en cada pantalla.
        isCompanyOwner: esAdminDeEmpresa && !!(membresia as any)?.es_dueno,
        impersonatedCompanyId: savedImpersonatedId || undefined,
        impersonatedCompanyName: savedImpersonatedName || undefined,
        isSuperAdmin: !!data.is_super_admin,
        baseRolePermissions: permisosDeSucursal(activeBranch.id),
        branchPermissions,
        branchRoleName: activeBranch.id ? branchRoleNames[activeBranch.id] : undefined,
        // Se conservan para mostrarlos, pero ya NO suman permisos: el acceso lo
        // decide el rol de la sucursal activa.
        customRoles: customRoles,
        companies: companyList,
        companyMaxUsers: maxUsers,
        branchMaxUsers: activeBranch.id ? (branchMaxUsersById[activeBranch.id] ?? null) : null,
        branchMaxUsersById,
        inventoryView: (data as any).pos_inventory_view === 'list' ? 'list' : 'grid',
      };
      setAppUser(user);
      if (!requireSelection) persistLocal(user);
    }
  }, []);

  useEffect(() => {
    let active = true;

    // onAuthStateChange emite INITIAL_SESSION al montar (con sesión o null),
    // así que cubre tanto la carga inicial como los cambios de sesión.
    const { data: sub } = supabase.auth.onAuthStateChange((_event, sess) => {
      if (!active) return;
      
      // Sesión "solo esta pestaña" reabierta en un contexto nuevo (el usuario
      // desmarcó "mantener sesión" y sessionStorage ya no existe): resolver el
      // estado de inmediato para que el efecto redirija a /login, y diferir el
      // signOut FUERA del callback — llamarlo dentro de onAuthStateChange
      // deadlockea el lock de auth de supabase-js (skeleton congelado).
      // En /reset-password la sesión es de recuperación (para poder fijar la
      // contraseña): no aplicar el auto-signout de "no mantener sesión", o el
      // enlace del correo quedaría inservible si el usuario desmarcó esa opción
      // en un login anterior en este navegador.
      const onResetPassword = typeof window !== 'undefined' && window.location.pathname === '/reset-password';
      if (sess?.user && !onResetPassword) {
        const keepSession = localStorage.getItem('keepSession');
        const tabSession = sessionStorage.getItem('tabSession');
        if (keepSession === 'false' && tabSession !== 'true') {
          setSession(null);
          setAppUser(null);
          clearLocal();
          setLoading(false);
          setTimeout(() => { supabase.auth.signOut({ scope: 'local' }); }, 0);
          return;
        }
      }

      setSession(sess);
      if (sess?.user) {
        // Diferir la consulta a la BD fuera del callback de auth (recomendado por Supabase).
        const uid = sess.user.id;
        const mail = sess.user.email ?? undefined;
        setTimeout(() => {
          if (!active) return;
          loadProfile(uid, mail).finally(() => { if (active) setLoading(false); });
        }, 0);
      } else {
        setModoBloqueo(null);
        setAppUser(null);
        clearLocal();
        setLoading(false);
      }
    });

    return () => { active = false; sub.subscription.unsubscribe(); };
  }, [loadProfile]);

  // Redirección basada en la SESIÓN (no en el perfil), para no rebotar al /login
  // mientras carga el perfil.
  useEffect(() => {
    if (loading) return;

    // BLINDAJE DEL ENLACE DE RECUPERACIÓN — HOY SOLO LIMPIA RESTOS.
    // Desde el 30-nov-2026 /reset-password abre la sesión de recuperación en un
    // cliente propio, solo en memoria: nunca llega a localStorage y nadie pone
    // ya 'pwRecoveryPending'. Lo que sigue queda para los navegadores que aún
    // guarden una sesión de recuperación de la versión anterior. Ojo: este
    // efecto corre en TODAS las pestañas que comparten localStorage; por eso la
    // versión anterior fallaba (la pestaña de /login cerraba en el servidor la
    // sesión que la de /reset-password necesitaba). No volver a marcar nada
    // aquí desde /reset-password.
    //
    // Historia: al abrir el enlace del correo, /reset-password llamaba a setSession() con
    // los tokens de recovery: eso crea una sesión real y persistente de
    // Supabase (guardada en localStorage). Esa sesión SOLO debe servir para
    // fijar una nueva contraseña dentro de /reset-password; jamás debe valer
    // como inicio de sesión. El marcador 'pwRecoveryPending' vive en localStorage
    // (durable y por-origen) para que el blindaje funcione incluso si el usuario
    // sale de la app a otro origen (p. ej. "Volver al inicio" → sellalles.com) y
    // regresa: sessionStorage se pierde al cruzar de origen, localStorage no.
    // Si hay sesión + marcador pendiente en cualquier ruta distinta de
    // /reset-password, cerramos la sesión. Se limpia el marcador aquí, así el
    // blindaje se dispara una sola vez y un login posterior funciona normal.
    if (session && pathname !== '/reset-password' &&
        (typeof window !== 'undefined') &&
        (localStorage.getItem('pwRecoveryPending') === '1' ||
         sessionStorage.getItem('passwordRecoveryActive') === '1')) {
      localStorage.removeItem('pwRecoveryPending');
      sessionStorage.removeItem('passwordRecoveryActive');
      setSession(null);
      setAppUser(null);
      clearLocal();
      setTimeout(() => { supabase.auth.signOut({ scope: 'local' }); }, 0);
      return;
    }

    const isPublic = publicRoutes.includes(pathname);
    if (!session && !isPublic) {
      router.replace('/login');
    } else if (session) {
      const hasMultipleCompanies = !!(appUser?.companies && appUser.companies.length > 1);
      const isImpersonating = !!appUser?.impersonatedCompanyId;
      const isClientRoute = !pathname.startsWith('/admin');

      // Las de SIN_REBOTE tampoco rebotan: quien atiende abre el enlace del
      // cliente en su propio teléfono para ver lo mismo que verá el cliente.
      if (isPublic && pathname !== '/reset-password' && !SIN_REBOTE.includes(pathname)) {
        // /reset-password se excluye: durante la recuperación se establece una
        // sesión temporal (para poder llamar updateUser), pero el usuario debe
        // quedarse ahí a fijar su contraseña, no rebotar al dashboard.
        if (appUser?.isSuperAdmin) {
          router.replace('/admin/companies');
        } else if (hasMultipleCompanies && !isImpersonating) {
          router.replace('/admin/empresas');
        } else {
          router.replace('/dashboard');
        }
      } else if (!isPublic) {
        if (appUser?.isSuperAdmin && !isImpersonating && isClientRoute) {
          router.replace('/admin/companies');
        } else if (hasMultipleCompanies && !isImpersonating && isClientRoute) {
          router.replace('/admin/empresas');
        }
      }
    }
  }, [session, loading, pathname, router, appUser]);

  const setImpersonatedCompany = useCallback(async (companyId: string | null, companyName: string | null, branch?: { id: string; name: string }) => {
    // Si no es super admin pero tiene múltiples compañías, actualizar su profiles.company_id en la base de datos
    if (appUser && !appUser.isSuperAdmin && appUser.companies && appUser.companies.length > 1) {
      // 1) Cambiar la empresa primero para que current_company_id() apunte a
      // ella en las queries siguientes. El trigger check_profile_company_access
      // valida que el usuario tenga la fila en profile_companies antes de
      // aceptar el cambio. (El RLS de branches ya permite leer las sucursales
      // de cualquier empresa donde el usuario sea miembro vía user_company_ids.)
      const { error } = await supabase
        .from('profiles')
        .update({ company_id: companyId, branch_id: null })
        .eq('id', appUser.id);

      if (error) {
        console.error('Error switching company:', error.message);
        return;
      }

      // 2) Ya dentro de la empresa destino: fijar la sucursal en BD.
      if (companyId) {
        if (branch) {
          await supabase.from('profiles').update({ branch_id: branch.id }).eq('id', appUser.id);
        } else {
          // Entró por el botón de la EMPRESA: fijar una sucursal de respaldo;
          // el selector, si aplica, la sobrescribirá al elegir.
          // Una de las que ya tiene asignadas: solo el admin de la empresa puede
          // entrar a otra (la base rechaza el cambio a los demás).
          const { data: asignadas } = await supabase
            .from('profile_branches')
            .select('branch_id')
            .eq('profile_id', appUser.id)
            .eq('company_id', companyId);
          const esAdmin = appUser.companies.find((c) => c.id === companyId)?.role === 'admin';

          let respaldo = supabase
            .from('branches')
            .select('id, name')
            .eq('company_id', companyId)
            .eq('is_active', true);
          if (!esAdmin) respaldo = respaldo.in('id', (asignadas ?? []).map((pb) => pb.branch_id));
          const { data: branchData } = await respaldo.limit(1);

          if (branchData && branchData[0]) {
            await supabase.from('profiles').update({ branch_id: branchData[0].id }).eq('id', appUser.id);
          }
        }
      }
    }

    // Selección de sucursal: aplica tanto a un usuario multi-empresa como a un
    // super admin impersonando una empresa. Entrar por una sucursal concreta
    // la fija y salta el selector tras el reload; entrar por el botón de la
    // EMPRESA limpia la marca para que, si tiene más de una sucursal, aparezca
    // el selector de esa empresa.
    if (companyId) {
      if (branch) {
        localStorage.setItem('userBranchId', branch.id);
        sessionStorage.setItem('branchSelectedThisSession', 'true');
      } else {
        localStorage.removeItem('userBranchId');
        sessionStorage.removeItem('branchSelectedThisSession');
      }
    }

    setAppUser((prev) => {
      if (!prev) return null;
      const updated = { 
        ...prev, 
        impersonatedCompanyId: companyId ?? undefined, 
        impersonatedCompanyName: companyName ?? undefined 
      };
      if (!companyId) {
        localStorage.removeItem('userImpersonatedCompany');
        localStorage.removeItem('userImpersonatedCompanyName');
      }
      persistLocal(updated);
      return updated;
    });

    // Force a reload so all contexts/providers re-fetch data for the new company
    setTimeout(() => {
      if (companyId) {
        window.location.href = '/dashboard';
      } else {
        window.location.href = appUser?.isSuperAdmin ? '/admin/companies' : '/admin/empresas';
      }
    }, 100);
  }, [appUser]);

  const setActiveBranch = useCallback((branchId: string, branchName: string) => {
    setAppUser((prev) => {
      if (!prev) return null;
      // Los permisos dependen de la sucursal, así que cambiar de sucursal cambia
      // lo que se puede hacer. Sale del mapa que ya se armó al cargar el perfil:
      // ni consulta extra ni recarga. Al super admin no se le tocan.
      const permisos = prev.isSuperAdmin
        ? prev.baseRolePermissions
        : unionPermissions([
            { permissions: prev.branchPermissions?.[branchId] ?? DEFAULT_CASHIER_PERMISSIONS },
            ...(prev.companies?.find((c) => c.id === prev.companyId)?.role === 'admin'
              ? [{ permissions: MANAGEMENT_PERMISSIONS }]
              : []),
          ]);
      const updated = {
        ...prev,
        activeBranchId: branchId,
        branch: branchName,
        baseRolePermissions: permisos,
        // El cupo mostrado también es el de la sucursal en la que se entra.
        branchMaxUsers: prev.branchMaxUsersById?.[branchId] ?? null,
      };
      persistLocal(updated);
      return updated;
    });
  }, []);

  // Preferencia de vista del panel de Inventario del POS (lista/imágenes):
  // por usuario, viaja con la cuenta sin importar el dispositivo. Se
  // actualiza en memoria al toque y se persiste en segundo plano.
  const setInventoryView = useCallback((view: 'list' | 'grid') => {
    setAppUser((prev) => {
      if (!prev) return null;
      const updated = { ...prev, inventoryView: view };
      persistLocal(updated);
      supabase.from('profiles').update({ pos_inventory_view: view }).eq('id', prev.id).then(() => {});
      return updated;
    });
  }, []);

  const signIn = async (email: string, pass: string) => {
    const { error } = await supabase.auth.signInWithPassword({ email, password: pass });
    if (error) throw error;

    // Quien acaba de entrar no puede estar impersonando nada, así que lo
    // elegido en una sesión anterior se descarta SIEMPRE: la empresa, que vivía
    // en localStorage y sobrevivía al login metiendo a la persona directa en la
    // última que usó, y la marca de sucursal ya elegida, que vive en
    // sessionStorage y sobrevive a un cierre de sesión en la misma pestaña.
    // Con las dos fuera, a quien alcanza varias empresas o varias sucursales se
    // le vuelve a preguntar en cada entrada.
    localStorage.removeItem('userImpersonatedCompany');
    localStorage.removeItem('userImpersonatedCompanyName');
    sessionStorage.removeItem('branchSelectedThisSession');

    // La cabecera de impersonación, además, la hornea el cliente de Supabase al
    // cargar su módulo. Cerrar sesión con el botón ya recarga duro, pero hay
    // caminos que no pasan por ahí — una sesión que caduca sola redirige a
    // /login sin recargar — y por ellos la cabecera de la sesión anterior
    // llegaría hasta esta.
    if (cabeceraImpersonacionHorneada) {
      // Sin la clave en localStorage, el módulo nace ya sin cabecera: no puede
      // volver a entrar aquí ni quedarse recargando en bucle.
      window.location.reload();
    }
  };

  const signUp = async (name: string, email: string, pass: string, businessName: string) => {
    const { data, error } = await supabase.auth.signUp({
      email,
      password: pass,
      // Metadata consumida por el trigger handle_new_user: crea la empresa con
      // este nombre en plan Gratis (trial). El plan/estado ya no se envían: el
      // registro es siempre prueba gratis; el upgrade se maneja aparte.
      options: { data: { name, company_name: businessName } },
    });
    if (error) throw error;
    return { needsConfirmation: !data.session };
  };

  // Todos los signOut de este archivo son 'local': cierran solo este navegador.
  // El de supabase-js por defecto es 'global' y revoca las sesiones de la cuenta
  // en todos los dispositivos (un cajero que sale en una caja tumbaba la otra, y
  // los cierres automáticos de arriba hacían lo mismo sin que nadie lo pidiera).
  // reset-password sí cierra en todos: tras cambiar la contraseña es lo correcto.
  const signOut = async () => {
    await supabase.auth.signOut({ scope: 'local' });
    clearLocal();
    resetCartStore();
    localStorage.removeItem('cartCompanyId');
    localStorage.removeItem('keepSession');
    sessionStorage.removeItem('tabSession');
    sessionStorage.removeItem('branchSelectedThisSession');
    sessionStorage.removeItem('passwordRecoveryActive');
    localStorage.removeItem('pwRecoveryPending');
    setAppUser(null);
    setSession(null);
    // Recarga dura, no router.replace. El cliente de Supabase hornea la
    // cabecera `x-impersonate-company` UNA sola vez, cuando se carga su módulo
    // (ver lib/supabase/client.ts). Con una navegación del lado del cliente el
    // módulo sobrevive al cierre de sesión y la cabecera vieja se va pegada a
    // la sesión siguiente: la base ve a un super admin "impersonando", con
    // is_super_admin() en falso, y el panel de Empresas le muestra dos empresas
    // en vez de todas hasta que alguien recarga a mano.
    //
    // Entrar a impersonar ya usaba location.href por esta misma razón; salir se
    // había quedado sin ella. De paso, empezar de cero es lo que uno quiere al
    // cambiar de cuenta: no queda nada del usuario anterior en memoria.
    window.location.replace('/login');
  };

  const refreshProfile = useCallback(async () => {
    if (appUser?.id) {
      await loadProfile(appUser.id, appUser.email);
    }
  }, [appUser?.id, appUser?.email, loadProfile]);

  // Suspensión y reactivación sin recargar: cada minuto y al volver a la
  // pestaña se mira el estado de la empresa activa. Si cambió (la suspendieron,
  // la reactivaron, cambió el motivo o el modo solo facturación), se recarga el
  // perfil y la app muestra o quita la pantalla de bloqueo. El super admin no
  // queda bloqueado, así que no hace falta para él.
  const empresaVigilada = appUser && !appUser.isSuperAdmin ? (appUser.impersonatedCompanyId || appUser.companyId) : undefined;
  const firmaEstado = appUser ? `${appUser.companyStatus}|${appUser.companySuspensionReason ?? ''}|${appUser.bloqueo ?? ''}` : '';
  useEffect(() => {
    if (!session || !empresaVigilada) return;
    let vivo = true;
    const revisar = async () => {
      const { data } = await supabase
        .from('companies').select('status, suspension_reason, solo_ventas, trial_ends_at')
        .eq('id', empresaVigilada).maybeSingle();
      if (!vivo || !data) return;
      const bloqueo = motivoDeBloqueo({
        esSuperAdmin: false,
        estado: (data as any).status,
        finPrueba: (data as any).trial_ends_at,
        soloVentas: !!(data as any).solo_ventas,
      });
      const firma = `${(data as any).status}|${(data as any).suspension_reason ?? ''}|${bloqueo ?? ''}`;
      if (firma !== firmaEstado) refreshProfile();
    };
    const intervalo = window.setInterval(revisar, 60_000);
    const alVolver = () => { if (document.visibilityState === 'visible') revisar(); };
    document.addEventListener('visibilitychange', alVolver);
    return () => {
      vivo = false;
      window.clearInterval(intervalo);
      document.removeEventListener('visibilitychange', alVolver);
    };
  }, [session, empresaVigilada, firmaEstado, refreshProfile]);

  // Estado de carga / transición: mostrar el skeleton a pantalla completa.
  if (loading) return <AppSkeleton message="Cargando plataforma..." />;
  const isPublic = publicRoutes.includes(pathname);
  // /reset-password se maneja aparte: aunque exista una sesión de recuperación,
  // la página debe renderizarse (el usuario está fijando su contraseña), no un
  // skeleton ni un rebote al dashboard.
  const isResetPassword = pathname === '/reset-password';
  // Sesión de recuperación fuera de /reset-password: NUNCA renderizar una
  // pantalla protegida, ni por un frame. El efecto de arriba ya la está
  // cerrando; aquí mostramos un skeleton neutro mientras se cierra y redirige a
  // /login (si no, el dashboard podría verse un instante antes de que corra el
  // efecto, ya que useEffect se ejecuta después del render).
  const recoveryPending = typeof window !== 'undefined' && localStorage.getItem('pwRecoveryPending') === '1';
  if (session && recoveryPending && !isResetPassword) return <AppSkeleton message="Cerrando sesión…" />;
  if (session && !appUser && !isResetPassword) return <AppSkeleton message="Cargando datos..." />;   // sesión activa, cargando perfil
  if (!session && !isPublic) return <AppSkeleton message="Cargando plataforma..." />;  // sin sesión, redirigiendo a login
  // Sesión activa pero seguimos en una ruta pública (login/reset-password): ya
  // se disparó el redirect a /dashboard pero el pathname todavía no lo refleja.
  // Sin este caso, aquí abajo se hace fallthrough a `children` y el formulario
  // de login remonta de golpe (con su estado en blanco) justo antes de que la
  // navegación termine — se ve como un parpadeo de vuelta al login.
  // Las de SIN_REBOTE no rebotan (ver el efecto de arriba): quien atiende abre el
  // enlace con la sesión abierta y tiene que ver la página, no este skeleton.
  if (session && isPublic && !isResetPassword && !SIN_REBOTE.includes(pathname)) {
    return <AppSkeleton message="Entrando..." />;
  }

  // Cuenta autenticada pero sin empresa: onboarding obligatorio antes de la app.
  if (session && appUser && needsCompany && !isPublic) {
    return <CreateCompanyScreen userName={appUser.name} onSignOut={signOut} />;
  }

  // Empresa suspendida por el super admin (lib/suspension.ts).
  if (session && appUser && appUser.companyStatus === 'suspended' && !appUser.isSuperAdmin && !isPublic) {
    return (
      <SuspendedScreen
        userName={appUser.name}
        companyName={appUser.companyName}
        motivo={appUser.companySuspensionReason}
        suspendedAt={appUser.companySuspendedAt}
        isAdmin={!!appUser.isCompanyAdmin}
        onSignOut={signOut}
        onRetry={refreshProfile}
        onGoToCompanies={
          appUser.companies && appUser.companies.length > 1
            ? () => setImpersonatedCompany(null, null)
            : undefined
        }
      />
    );
  }

  // Todas las sucursales del usuario están desactivadas: no puede operar.
  if (session && appUser && noActiveBranches && !appUser.isSuperAdmin && !isPublic) {
    return <BranchInactiveScreen userName={appUser.name} onSignOut={signOut} />;
  }

  // Cuenta autenticada con múltiples sucursales, pero sin seleccionar una aún
  if (session && appUser && needsBranchSelection && !isPublic) {
    return (
      <BranchSelector
        userName={appUser.name}
        branches={appUser.branches || []}
        onSelect={(id, name) => {
          sessionStorage.setItem('branchSelectedThisSession', 'true');
          setActiveBranch(id, name);
          setNeedsBranchSelection(false);
          // Super admin SIN impersonar (caso residual/defensivo): ir a la
          // plataforma. Impersonando una empresa, o usuario normal: ir al
          // dashboard de esa empresa.
          if (appUser?.isSuperAdmin && !appUser.impersonatedCompanyId) {
            router.replace('/admin/companies');
          } else {
            router.replace('/dashboard');
          }
        }}
        onSignOut={signOut}
        onGoToCompanies={
          appUser.companies && appUser.companies.length > 1
            ? () => setImpersonatedCompany(null, null)
            : undefined
        }
      />
    );
  }

  return (
    <AuthContext.Provider value={{ appUser, loading, signIn, signUp, signOut, setImpersonatedCompany, setActiveBranch, setInventoryView, refreshProfile }}>
      {children}
    </AuthContext.Provider>
  );
}

export const useAuth = (): AuthContextType => {
  const context = useContext(AuthContext);
  if (context === undefined) throw new Error('useAuth must be used within an AuthProvider');
  return context;
};
