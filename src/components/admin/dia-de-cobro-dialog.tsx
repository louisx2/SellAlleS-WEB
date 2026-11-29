'use client';

// Día de cobro de una empresa (companies.dia_de_cobro). Sin él, cada sucursal
// paga en el aniversario de su alta. Con él, desde la fecha elegida todas las
// sucursales pagan ese día del mes: la base ajusta por días la última cuota de
// cada sucursal (precio / 30 por día) para que todas lleguen juntas al primer
// día de cobro, y las cuotas anteriores no cambian. Si el mes no tiene ese día
// (30 en febrero), se cobra el último día del mes.

import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useToast } from '@/hooks/use-toast';
import { supabase } from '@/lib/supabase/client';
import type { Company } from '@/lib/types';
import { formatCurrency } from '@/lib/utils';
import { fmtDate } from '@/components/admin/cobros-fila';
import { cuentaDesdeJson, type CobroEmpresa } from '@/lib/subscription-status';

const hoyLocal = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export function DiaDeCobroDialog({ company, cuenta, onClose, onDone }: {
  company: Company | null;
  cuenta?: CobroEmpresa;
  onClose: () => void;
  onDone: () => void;
}) {
  const { toast } = useToast();
  const [dia, setDia] = useState<string>('');
  const [desde, setDesde] = useState('');
  const [guardando, setGuardando] = useState(false);

  useEffect(() => {
    if (company) {
      setDia(cuenta?.diaDeCobro != null ? String(cuenta.diaDeCobro) : '');
      setDesde(cuenta?.diaDeCobroDesde ?? hoyLocal());
    }
  }, [company, cuenta]);

  const guardar = async (quitar: boolean) => {
    if (!company) return;
    const valor = quitar || dia === '' ? null : Number(dia);
    if (valor != null && !desde) {
      toast({ title: 'Falta la fecha', description: 'Elige desde cuándo rige el día de cobro.', variant: 'destructive' });
      return;
    }
    setGuardando(true);
    const { data, error } = await supabase.rpc('poner_dia_de_cobro', {
      p_company_id: company.id, p_dia: valor, p_desde: valor == null ? null : desde,
    });
    setGuardando(false);
    if (error) {
      toast({ title: 'No se pudo guardar', description: error.message, variant: 'destructive' });
      return;
    }
    const c = data ? cuentaDesdeJson(data) : null;
    const proxima = c?.cuentas.map((x) => x.proximaCuota).filter(Boolean).sort()[0] ?? null;
    toast({
      title: 'Día de cobro actualizado',
      description: [
        valor == null
          ? `${company.name}: cada sucursal vuelve a pagar el día de su alta.`
          : `${company.name} paga el día ${valor} de cada mes.`,
        c && c.saldo > 0.005 ? `Debe ${formatCurrency(c.saldo)}.` : null,
        proxima ? `Próxima cuota: ${fmtDate(proxima)}.` : null,
      ].filter(Boolean).join(' '),
    });
    onDone();
    onClose();
  };

  const tiene = cuenta?.diaDeCobro != null;

  return (
    <Dialog open={!!company} onOpenChange={(o) => { if (!o && !guardando) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Día de cobro de {company?.name}</DialogTitle>
          <DialogDescription>
            Todas las sucursales pagan el mismo día del mes. La última cuota de cada una se ajusta por días
            (precio ÷ 30 por día) para que lleguen juntas al primer día de cobro; las cuotas anteriores no cambian.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-1">
          <Label htmlFor="dc-dia">Día del mes</Label>
          <select
            id="dc-dia" value={dia} onChange={(e) => setDia(e.target.value)}
            className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
          >
            <option value="">Cada sucursal el día de su alta</option>
            {Array.from({ length: 31 }, (_, i) => i + 1).map((d) => (
              <option key={d} value={d}>El {d} de cada mes</option>
            ))}
          </select>
          <p className="text-xs text-muted-foreground">Si el mes no tiene ese día (30 en febrero), se cobra el último día del mes.</p>
        </div>
        {dia !== '' && (
          <div className="space-y-1">
            <Label htmlFor="dc-desde">Desde</Label>
            <Input id="dc-desde" type="date" value={desde} onChange={(e) => setDesde(e.target.value)} />
            <p className="text-xs text-muted-foreground">
              Las cuotas que vencen antes de esta fecha se quedan como están. Normalmente, hoy.
            </p>
          </div>
        )}
        <DialogFooter className="gap-2 sm:justify-between">
          <Button variant="ghost" onClick={() => guardar(true)} disabled={guardando || !tiene}>
            Quitar día de cobro
          </Button>
          <div className="flex gap-2">
            <Button variant="secondary" onClick={onClose} disabled={guardando}>Cancelar</Button>
            <Button onClick={() => guardar(false)} disabled={guardando || dia === ''}>
              {guardando && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Guardar
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
