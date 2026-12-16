'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useToast } from '@/hooks/use-toast';
import { supabase } from '@/lib/supabase/client';
import { roleToRow } from '@/lib/supabase/mappers';
import {
  PERMISSION_ACTIONS, PERMISSION_RESOURCES, RESOURCE_MODULE, REPORT_ITEMS,
  actionsFor, isMinimumPermission, withSystemRoleMinimums,
} from '@/lib/permissions';
import type { ModuleKey } from '@/lib/modules';
import type { PermissionAction, PermissionResource, Role, RolePermissions } from '@/lib/types';

interface RoleDialogProps {
  role: Role | null;
  companyId: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: () => Promise<void> | void;
  // Módulos activados para la empresa que se está editando: un recurso solo
  // se muestra en la grilla si su módulo (RESOURCE_MODULE) está activado, o
  // si es un recurso núcleo (no aparece en el mapa).
  isModuleEnabled: (key: ModuleKey) => boolean;
}

const emptyPermissions: RolePermissions = {};

export function RoleDialog({ role, companyId, open, onOpenChange, onSaved, isModuleEnabled }: RoleDialogProps) {
  const { toast } = useToast();
  const isEditMode = !!role;
  const isSystem = !!role?.isSystem;
  // El nombre/clave de Administrador/Cajero son su identidad, siempre fijos.
  // Sus permisos SÍ controlan acceso real, y quien decide qué hace su gente es
  // el dueño del negocio: el admin de la empresa los edita igual que el super
  // admin. Lo que no puede es dejarlos sin lo mínimo para trabajar — de eso se
  // encarga SYSTEM_ROLE_MIN_PERMISSIONS, que va marcado y desactivado.


  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [permissions, setPermissions] = useState<RolePermissions>(emptyPermissions);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName(role?.name ?? '');
    setDescription(role?.description ?? '');
    setPermissions(role?.permissions ?? {});
  }, [open, role]);

  // Un recurso se ofrece si su módulo está encendido para la empresa. La
  // excepción son los que el rol YA tiene concedidos: esconder un permiso
  // vigente lo deja imposible de quitar y hace creer que el rol no lo tiene
  // (es lo que pasaba con Caja al apagar el módulo).
  const visibleResources = useMemo(
    () => PERMISSION_RESOURCES.filter((r) => {
      const mod = RESOURCE_MODULE[r.key];
      if (!mod || isModuleEnabled(mod)) return true;
      return (permissions[r.key]?.length ?? 0) > 0;
    }),
    [isModuleEnabled, permissions]
  );
  const showReportsTab = visibleResources.some((r) => r.key === 'reports');

  const toggle = (resource: PermissionResource, action: PermissionAction, checked: boolean) => {
    if (isMinimumPermission(isSystem, resource, action)) return;
    setPermissions((prev) => {
      const current = new Set(prev[resource] ?? []);
      if (checked) current.add(action); else current.delete(action);
      return { ...prev, [resource]: Array.from(current) };
    });
  };

  // reports_visible ausente = todos visibles; al desmarcar el primero se
  // arranca desde "todos" y se le quita ese uno.
  const toggleReport = (slug: string, checked: boolean) => {
    setPermissions((prev) => {
      const current = new Set(prev.reports_visible ?? REPORT_ITEMS.map((r) => r.slug));
      if (checked) current.add(slug); else current.delete(slug);
      return { ...prev, reports_visible: Array.from(current) };
    });
  };
  // Al guardar se usa la lista completa: uno que no sale aquí (módulo apagado) sigue como «todos».
  const reportesVisibles = REPORT_ITEMS.filter((r) => !r.module || isModuleEnabled(r.module));
  const isReportChecked = (slug: string) => (permissions.reports_visible ?? REPORT_ITEMS.map((r) => r.slug)).includes(slug);
 
  const handleToggleColumn = (action: PermissionAction, checked: boolean) => {
    setPermissions((prev) => {
      const newPerms = { ...prev };
      visibleResources.forEach((r) => {
        // Un recurso que no admite esta acción (p. ej. Ventas rápidas, solo Crear) no se toca.
        if (!actionsFor(r.key).includes(action)) return;
        if (isMinimumPermission(isSystem, r.key, action)) return;
        const current = new Set(newPerms[r.key] ?? []);
        if (checked) current.add(action); else current.delete(action);
        newPerms[r.key] = Array.from(current);
      });
      return newPerms;
    });
  };

  const handleToggleAll = (checked: boolean) => {
    setPermissions((prev) => {
      const newPerms = { ...prev };
      visibleResources.forEach((r) => {
        newPerms[r.key] = checked
          ? actionsFor(r.key)
          : PERMISSION_ACTIONS.filter((a) => isMinimumPermission(isSystem, r.key, a.key)).map((a) => a.key);
      });
      return newPerms;
    });
  };

  const handleSave = async () => {
    if (!name.trim()) {
      toast({ title: 'Falta el nombre', description: 'Ponle un nombre al rol.', variant: 'destructive' });
      return;
    }
    setSaving(true);
    const permissionsToSave = isSystem ? withSystemRoleMinimums(permissions) : permissions;
    try {
      if (isEditMode && role) {
        const { error } = await supabase.from('roles').update(roleToRow({ name: name.trim(), description, permissions: permissionsToSave })).eq('id', role.id);
        if (error) throw error;
        toast({ title: 'Rol actualizado' });
      } else {
        if (!companyId) throw new Error('No hay una empresa activa.');
        const { error } = await supabase.from('roles').insert({ ...roleToRow({ name: name.trim(), description, permissions: permissionsToSave }), company_id: companyId });
        if (error) throw error;
        toast({ title: 'Rol creado' });
      }
      onOpenChange(false);
      await onSaved();
    } catch (err: any) {
      toast({ title: 'No se pudo guardar', description: err?.message ?? 'Error.', variant: 'destructive' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {isEditMode ? 'Editar rol' : 'Nuevo rol'}
            {isSystem && <Badge variant="outline">Rol de sistema</Badge>}
          </DialogTitle>
          <DialogDescription>
            {isSystem
              ? 'Puedes ajustar a qué secciones llega este rol de sistema. El nombre y la clave quedan fijos, y el Carrito y el Dashboard no se pueden quitar para que nadie se quede sin poder trabajar.'
              : 'Define a qué secciones tiene acceso este rol y qué puede hacer en cada una.'}
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-4 py-2">
          <div className="grid grid-cols-2 gap-4">
            <div className="grid gap-2">
              <Label htmlFor="role-name">Nombre</Label>
              <Input id="role-name" value={name} onChange={(e) => setName(e.target.value)} disabled={isSystem} placeholder="Ej: Gerente de Inventario" />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="role-desc">Descripción</Label>
              <Input id="role-desc" value={description} onChange={(e) => setDescription(e.target.value)} disabled={isSystem} />
            </div>
          </div>

          {showReportsTab ? (
            <Tabs defaultValue="permisos">
              <TabsList>
                <TabsTrigger value="permisos">Permisos</TabsTrigger>
                <TabsTrigger value="reportes">Reportes</TabsTrigger>
              </TabsList>
              <TabsContent value="permisos">
                <PermissionsGrid
                  resources={visibleResources}
                  permissions={permissions}
                  isSystemRole={isSystem}
                  toggle={toggle}
                  onToggleColumn={handleToggleColumn}
                  onToggleAll={handleToggleAll}
                />
              </TabsContent>
              <TabsContent value="reportes">
                <div className="rounded-lg border p-3 grid gap-2 bg-card">
                  <div className="flex items-center justify-between border-b pb-2 mb-1">
                    <label className="flex items-center gap-2 text-sm font-semibold cursor-pointer select-none">
                      <Checkbox
                        checked={reportesVisibles.every((r) => isReportChecked(r.slug))}
                        onCheckedChange={(checked) => {
                          setPermissions((prev) => ({
                            ...prev,
                            reports_visible: checked ? REPORT_ITEMS.map((r) => r.slug) : [],
                          }));
                        }}
                      />
                      Seleccionar Todos los Reportes
                    </label>
                    <p className="text-xs text-muted-foreground">
                      Elige qué reportes puede ver este rol.
                    </p>
                  </div>
                  <div className="grid grid-cols-2 gap-2 pt-1">
                    {reportesVisibles.map((item) => (
                      <label key={item.slug} className="flex items-center gap-2 text-sm p-1.5 rounded hover:bg-muted/50 cursor-pointer select-none">
                        <Checkbox
                          checked={isReportChecked(item.slug)}
                            onCheckedChange={(c) => toggleReport(item.slug, !!c)}
                        />
                        {item.label}
                      </label>
                    ))}
                  </div>
                </div>
              </TabsContent>
            </Tabs>
          ) : (
            <PermissionsGrid
              resources={visibleResources}
              permissions={permissions}
              isSystemRole={isSystem}
              toggle={toggle}
              onToggleColumn={handleToggleColumn}
              onToggleAll={handleToggleAll}
            />
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>Cerrar</Button>
          <Button onClick={handleSave} disabled={saving}>{saving ? 'Guardando…' : 'Guardar'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function PermissionsGrid({
  resources, permissions, isSystemRole, toggle, onToggleColumn, onToggleAll,
}: {
  resources: { key: PermissionResource; label: string; actions?: PermissionAction[] }[];
  permissions: RolePermissions;
  /** Administrador/Cajero: sus mínimos van marcados y no se pueden desmarcar. */
  isSystemRole: boolean;
  toggle: (resource: PermissionResource, action: PermissionAction, checked: boolean) => void;
  onToggleColumn?: (action: PermissionAction, checked: boolean) => void;
  onToggleAll?: (checked: boolean) => void;
}) {
  const isChecked = (resource: PermissionResource, action: PermissionAction) =>
    !!permissions[resource]?.includes(action) || isMinimumPermission(isSystemRole, resource, action);

  // Cada fila solo cuenta con las acciones que su recurso admite: Ventas
  // rápidas solo tiene Crear y no debe impedir que "Ver" quede marcada.
  const isAllChecked = resources.length > 0 && resources.every(
    (r) => actionsFor(r.key).every((a) => isChecked(r.key, a))
  );

  const isColumnChecked = (action: PermissionAction) => {
    const rows = resources.filter((r) => actionsFor(r.key).includes(action));
    return rows.length > 0 && rows.every((r) => isChecked(r.key, action));
  };

  return (
    <div className="rounded-lg border overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b bg-muted/30">
            <th className="text-left p-2 font-medium">
              <div className="flex items-center gap-2 whitespace-nowrap">
                {onToggleAll && (
                  <Checkbox
                    checked={isAllChecked}
                    onCheckedChange={(c) => onToggleAll(!!c)}
                  />
                )}
                <span>Sección</span>
              </div>
            </th>
            {PERMISSION_ACTIONS.map((a) => (
              <th key={a.key} className="text-center p-2 font-medium whitespace-nowrap">
                <div className="flex flex-col items-center gap-1.5 min-w-[60px]">
                  <span>{a.label}</span>
                  {onToggleColumn && (
                    <Checkbox
                      checked={isColumnChecked(a.key)}
                      onCheckedChange={(c) => onToggleColumn(a.key, !!c)}
                    />
                  )}
                </div>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {resources.map((r) => (
            <tr key={r.key} className="border-b last:border-0 hover:bg-muted/10">
              <td className="p-2 font-medium">{r.label}</td>
              {PERMISSION_ACTIONS.map((a) => (
                <td key={a.key} className="text-center p-2">
                  {actionsFor(r.key).includes(a.key) && (
                    <Checkbox
                      checked={isChecked(r.key, a.key)}
                      disabled={isMinimumPermission(isSystemRole, r.key, a.key)}
                      onCheckedChange={(c) => toggle(r.key, a.key, !!c)}
                    />
                  )}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
