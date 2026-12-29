'use client';

import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { PERSONA_VACIA, PersonaSinRnc, type DatosDePersona } from '@/components/compras/persona-sin-rnc';
import { QuienDaComprobante, type QuienDa } from '@/components/compras/quien-da-comprobante';
import { avisarCambioDeEcf } from '@/components/ecf/ecf-problemas-banner';
import { useCompraAPersona } from '@/hooks/use-compra-persona';
import { useToast } from '@/hooks/use-toast';
import { useExpenses } from '@/context/expense-provider';
import { useAuth } from '@/context/auth-provider';
import { useCompanyProfile } from '@/context/company-profile-provider';
import { EXPENSE_TYPES_606, PAYMENT_FORMS_606 } from '@/lib/dgii-606';
import { conceptoDe } from '@/lib/comprobante-compra';
import { fechaLocal, hoyLocal } from '@/lib/subscription-status';
import type { Expense } from '@/lib/types';

interface ExpenseDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Presente = editar; ausente = crear. */
  expense?: Expense;
}

const formVacio = () => ({
  description: '',
  amount: '',
  category: '',
  date: hoyLocal(),
  rnc: '',
  ncf: '',
  expenseType: '',
  itbisAmount: '',
  isGoods: false,
  paymentForm: '01',
});

// Un gasto se paga al registrarse: a crédito va en Cuentas por Pagar.
const FORMAS_A_PERSONA = PAYMENT_FORMS_606.filter((p) => ['01', '02', '03', '07'].includes(p.code));

// Alta/edición de gastos. Quién da el comprobante solo se pregunta en empresas formalizadas:
// con la factura del suplidor, o con el comprobante de compra que emite la empresa, el gasto
// entra al Formato 606.
export function ExpenseDialog({ open, onOpenChange, expense }: ExpenseDialogProps) {
  const { addExpense, updateExpense, addExpenseAPersona } = useExpenses();
  const { appUser } = useAuth();
  const { profile } = useCompanyProfile();
  const { toast } = useToast();
  const [form, setForm] = useState(formVacio);
  const [quien, setQuien] = useState<QuienDa>('ninguno');
  const [persona, setPersona] = useState<DatosDePersona>(PERSONA_VACIA);
  const [saving, setSaving] = useState(false);
  const withNcf = quien === 'factura';
  const aPersona = quien === 'persona';
  const compra = useCompraAPersona({
    activo: open && aPersona, documento: persona.documento, fecha: form.date, montos: [Number(form.amount)],
    concepto: persona.concepto, exento: persona.exento, asumido: persona.asumido,
  });

  useEffect(() => {
    if (!open) return;
    setPersona(PERSONA_VACIA);
    if (expense) {
      setForm({
        description: expense.description,
        amount: String(expense.amount),
        category: expense.category,
        date: fechaLocal(expense.date),
        rnc: expense.rnc ?? '',
        ncf: expense.ncf ?? '',
        expenseType: expense.expenseType ?? '',
        itbisAmount: expense.itbisAmount ? String(expense.itbisAmount) : '',
        isGoods: expense.isGoods,
        paymentForm: expense.paymentForm ?? '01',
      });
      // Si la DGII dijo que es contribuyente, lo que falta es anotar su factura.
      setQuien(expense.ncf || expense.compra?.status === 'no_corresponde' ? 'factura' : 'ninguno');
    } else {
      setForm(formVacio());
      setQuien('ninguno');
    }
  }, [open, expense]);

  const set = (patch: Partial<ReturnType<typeof formVacio>>) => setForm((f) => ({ ...f, ...patch }));

  const cambiarQuien = (v: QuienDa) => {
    setQuien(v);
    if (v === 'persona' && !FORMAS_A_PERSONA.some((p) => p.code === form.paymentForm)) set({ paymentForm: '01' });
  };
  // Cada concepto trae su tipo de gasto; se puede cambiar después.
  const cambiarPersona = (cambio: Partial<DatosDePersona>) => {
    setPersona((p) => ({ ...p, ...cambio }));
    if (cambio.concepto) set({ expenseType: conceptoDe(cambio.concepto).tipoGasto });
  };

  const handleSave = async () => {
    const amount = Number(form.amount);
    const itbis = Number(form.itbisAmount || 0);
    if (!form.description.trim() || !Number.isFinite(amount) || amount <= 0) {
      toast({ title: 'Datos incompletos', description: 'Descripción y monto mayor que cero son obligatorios.', variant: 'destructive' });
      return;
    }
    if (aPersona) {
      if (!compra.pago || !compra.cedula || !persona.concepto) return;
      if (!persona.nombre.trim()) {
        toast({ title: 'Falta el nombre', description: 'Escribe el nombre de la persona.', variant: 'destructive' });
        return;
      }
      setSaving(true);
      try {
        await addExpenseAPersona({
          expenseId: expense?.id, fecha: form.date, descripcion: form.description.trim(), categoria: form.category.trim(),
          tipoGasto: form.expenseType, formaPago: form.paymentForm, documento: compra.cedula, nombre: persona.nombre.trim(),
          concepto: persona.concepto, acordado: amount, exento: persona.exento, asumido: persona.asumido, pago: compra.pago,
        });
        toast({
          title: expense ? 'Gasto actualizado' : 'Gasto registrado',
          description: compra.aviso?.tono === 'ok' ? 'El comprobante de compra se está enviando a la DGII.' : 'El comprobante de compra quedó pendiente.',
        });
        avisarCambioDeEcf();
        onOpenChange(false);
      } catch (e: any) {
        toast({ title: 'No se pudo guardar el gasto', description: e?.message || 'Inténtalo de nuevo.', variant: 'destructive' });
        // La regla, el ISR o la DGII pudieron cambiar con el formulario abierto.
        compra.refrescar();
      } finally {
        setSaving(false);
      }
      return;
    }
    if (withNcf) {
      const rncDigits = form.rnc.replace(/\D/g, '');
      if (!/^[BE]\d{10,12}$/i.test(form.ncf.trim())) {
        toast({ title: 'NCF inválido', description: 'El NCF debe tener el formato B0100000001 (o e-CF).', variant: 'destructive' });
        return;
      }
      if (rncDigits.length !== 9 && rncDigits.length !== 11) {
        toast({ title: 'RNC/Cédula inválido', description: 'El RNC tiene 9 dígitos y la cédula 11.', variant: 'destructive' });
        return;
      }
      if (!form.expenseType) {
        toast({ title: 'Falta el tipo de gasto', description: 'Elige el tipo de bienes/servicios del 606.', variant: 'destructive' });
        return;
      }
      if (!Number.isFinite(itbis) || itbis < 0 || itbis >= amount) {
        toast({ title: 'ITBIS inválido', description: 'El ITBIS debe ser menor que el monto total del gasto.', variant: 'destructive' });
        return;
      }
    }

    const data: Omit<Expense, 'id'> = {
      description: form.description.trim(),
      amount,
      category: form.category.trim(),
      date: new Date(`${form.date}T12:00:00`),
      branchId: appUser?.branch ?? '',
      rnc: withNcf ? form.rnc : undefined,
      ncf: withNcf ? form.ncf : undefined,
      expenseType: withNcf ? form.expenseType : undefined,
      itbisAmount: withNcf ? itbis : 0,
      isGoods: withNcf ? form.isGoods : false,
      paymentForm: withNcf ? form.paymentForm : undefined,
      userName: appUser?.name,
    };

    setSaving(true);
    try {
      if (expense) await updateExpense(expense.id, data);
      else await addExpense(data);
      toast({ title: expense ? 'Gasto actualizado' : 'Gasto registrado' });
      onOpenChange(false);
    } catch (error: any) {
      toast({
        title: 'No se pudo guardar el gasto',
        description: error?.message?.includes('expenses_company_rnc_ncf_key')
          ? 'Ya existe un gasto con ese NCF y ese RNC.'
          : error?.message ?? 'Inténtalo de nuevo.',
        variant: 'destructive',
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !saving && onOpenChange(v)}>
      <DialogContent className="sm:max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{expense ? 'Editar gasto' : 'Nuevo gasto'}</DialogTitle>
          <DialogDescription>
            Registra el gasto en la sucursal {appUser?.branch || 'actual'}.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-1">
            <Label htmlFor="exp-desc">Descripción</Label>
            <Input
              id="exp-desc"
              placeholder="Ej: Combustible camioneta"
              value={form.description}
              onChange={(e) => set({ description: e.target.value })}
            />
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <div className="space-y-1">
              <Label htmlFor="exp-amount">{!aPersona ? 'Monto (RD$)' : persona.asumido && compra.seLeDescuenta ? 'Lo que recibió (RD$)' : 'Acordado (RD$)'}</Label>
              <Input
                id="exp-amount"
                type="number"
                min={0}
                step="0.01"
                value={form.amount}
                onChange={(e) => set({ amount: e.target.value })}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="exp-date">Fecha</Label>
              <Input
                id="exp-date"
                type="date"
                max={aPersona ? hoyLocal() : undefined}
                value={form.date}
                onChange={(e) => e.target.value && set({ date: e.target.value })}
              />
            </div>
            <div className="space-y-1 col-span-2 sm:col-span-1">
              <Label htmlFor="exp-cat">Categoría</Label>
              <Input
                id="exp-cat"
                placeholder="Ej: Transporte"
                value={form.category}
                onChange={(e) => set({ category: e.target.value })}
              />
            </div>
          </div>

          {profile.isFormalized && (
            <>
              <QuienDaComprobante valor={quien} onCambio={cambiarQuien} disabled={saving} />

              {aPersona && (
                <PersonaSinRnc valor={persona} onCambio={cambiarPersona} compra={compra} queda="El gasto queda en" disabled={saving}>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="space-y-1">
                      <Label htmlFor="exp-tipo" className="text-xs">Tipo de gasto (casilla 3)</Label>
                      <Select value={form.expenseType} onValueChange={(v) => set({ expenseType: v })} disabled={saving}>
                        <SelectTrigger id="exp-tipo"><SelectValue placeholder="Selecciona el tipo" /></SelectTrigger>
                        <SelectContent>
                          {EXPENSE_TYPES_606.map((t) => <SelectItem key={t.code} value={t.code}>{t.label}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor="exp-forma" className="text-xs">Forma de pago</Label>
                      <Select value={form.paymentForm} onValueChange={(v) => set({ paymentForm: v })} disabled={saving}>
                        <SelectTrigger id="exp-forma"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          {FORMAS_A_PERSONA.map((p) => <SelectItem key={p.code} value={p.code}>{p.label}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                </PersonaSinRnc>
              )}

              {withNcf && (
                <>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <Label htmlFor="exp-ncf" className="text-xs">NCF</Label>
                      <Input
                        id="exp-ncf"
                        placeholder="B0100000123"
                        className="font-mono"
                        value={form.ncf}
                        onChange={(e) => set({ ncf: e.target.value.toUpperCase() })}
                        maxLength={13}
                      />
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor="exp-rnc" className="text-xs">RNC/Cédula del suplidor</Label>
                      <Input
                        id="exp-rnc"
                        placeholder="131234567"
                        value={form.rnc}
                        onChange={(e) => set({ rnc: e.target.value })}
                        maxLength={13}
                      />
                    </div>
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Tipo de bienes/servicios (casilla 3)</Label>
                    <Select value={form.expenseType} onValueChange={(v) => set({ expenseType: v })}>
                      <SelectTrigger><SelectValue placeholder="Selecciona el tipo" /></SelectTrigger>
                      <SelectContent>
                        {EXPENSE_TYPES_606.map((t) => (
                          <SelectItem key={t.code} value={t.code}>{t.label}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                    <div className="space-y-1">
                      <Label htmlFor="exp-itbis" className="text-xs">ITBIS incluido (RD$)</Label>
                      <Input
                        id="exp-itbis"
                        type="number"
                        min={0}
                        step="0.01"
                        placeholder="0.00"
                        value={form.itbisAmount}
                        onChange={(e) => set({ itbisAmount: e.target.value })}
                      />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs">Bienes o servicios</Label>
                      <Select
                        value={form.isGoods ? 'goods' : 'services'}
                        onValueChange={(v) => set({ isGoods: v === 'goods' })}
                      >
                        <SelectTrigger><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="services">Servicios</SelectItem>
                          <SelectItem value="goods">Bienes</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-1 col-span-2 sm:col-span-1">
                      <Label className="text-xs">Forma de pago</Label>
                      <Select value={form.paymentForm} onValueChange={(v) => set({ paymentForm: v })}>
                        <SelectTrigger><SelectValue /></SelectTrigger>
                        <SelectContent>
                          {PAYMENT_FORMS_606.map((p) => (
                            <SelectItem key={p.code} value={p.code}>{p.label}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                </>
              )}
            </>
          )}
        </div>

        <DialogFooter className="items-center gap-2 sm:gap-0">
          {aPersona && compra.falta && <p className="text-xs text-muted-foreground sm:mr-auto" role="status">{compra.falta}</p>}
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            Cancelar
          </Button>
          <Button type="button" onClick={handleSave} disabled={saving || (aPersona && !compra.listo)}>
            {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {expense ? 'Guardar cambios' : 'Registrar gasto'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
