'use client';

import { Separator } from '@/components/ui/separator';
import { useTicketProfile } from '@/hooks/use-ticket-profile';
import { formatCurrency } from '@/lib/utils';
import { propinaDentroDelPrecio } from '@/lib/totales-venta';
import { FREQUENCY_LABEL } from '@/lib/frequency';
import { parseYmd, scheduleDueDate } from '@/lib/financing-schedule';
import { formatLineQty } from '@/lib/line-format';
import type { Sale } from '@/lib/types';
import { cuotasParaTicket } from '@/lib/plan-largo';

interface PaymentPlanContentProps {
  sale: Sale;
  /** Copia para el papel térmico: con más de 24 cuotas, solo las próximas 12. */
  compacto?: boolean;
}

// Cronograma de cuotas imprimible. Usa las cuotas reales de la base
// (sale.installments); si aún no están cargadas, estima desde el plan.
export function PaymentPlanContent({ sale, compacto = false }: PaymentPlanContentProps) {
  // Perfil de la sucursal de la venta (branchId guarda el nombre), con herencia de la empresa.
  const profile = useTicketProfile(sale.branchId);
  const fin = sale.financingDetails;
  // Los planes anteriores a la frecuencia son todos mensuales.
  const frequency = fin?.frequency ?? 'monthly';
  // Plan refinanciado: se imprimen solo las cuotas del plan vigente; lo que se
  // pagó del anterior va resumido en una línea.
  const refinancedAt = fin?.refinancedAt ? new Date(fin.refinancedAt) : null;
  const firstInstallment = fin?.firstInstallment ?? 1;
  const previousPlanPaid = (sale.installments ?? [])
    .filter((i) => i.number < firstInstallment)
    .reduce((acc, i) => acc + i.amount, 0);
  const planInstallments = (sale.installments ?? []).filter((i) => i.number >= firstInstallment);

  const rows = planInstallments.length > 0
    ? planInstallments.map((i) => ({
        number: i.number,
        dueDate: new Date(i.dueDate + 'T00:00:00'),
        amount: i.amount,
        paidAmount: i.paidAmount,
        status: i.status,
      }))
    : Array.from({ length: fin?.installments ?? 0 }, (_, k) => ({
        number: k + 1,
        dueDate: scheduleDueDate(new Date(sale.createdAt), frequency, k + 1,
          fin?.firstDueDate ? parseYmd(fin.firstDueDate) : null),
        amount: fin?.installmentAmount ?? 0,
        paidAmount: 0,
        status: 'pending' as const,
      }));

  // En pantalla y en el PDF va el plan completo; en el térmico, recortado.
  const filas = compacto ? cuotasParaTicket(rows) : { mostrar: rows, restantes: 0 };

  return (
    <div className="text-left space-y-1">
      {profile.ticketLogoUrl && (
        <div className="flex justify-center pb-1">
          <img src={profile.ticketLogoUrl} alt="" style={{ maxHeight: 85, maxWidth: '80%', objectFit: 'contain' }} />
        </div>
      )}
      <h3 className="text-lg font-semibold text-center">{profile.name}</h3>
      {profile.secondaryName && <p className="text-sm font-medium text-center">{profile.secondaryName}</p>}
      <div className="text-xs text-muted-foreground text-center">
        {profile.address && <p>{profile.address}</p>}
        {profile.rnc && <p>RNC: {profile.rnc}</p>}
        {profile.phone && <p>Tel: {profile.phone}</p>}
      </div>
      <Separator className="my-2" />
      <div className="text-xs pt-1 space-y-0.5">
        <p className="font-semibold uppercase">Plan de Pagos — Financiamiento</p>
        <p className="uppercase">Venta: {sale.id}</p>
        <p className="uppercase">Fecha: {new Date(sale.createdAt).toLocaleDateString('es-DO')}</p>
        {refinancedAt && (
          <p className="font-semibold uppercase">Refinanciado el {refinancedAt.toLocaleDateString('es-DO')}</p>
        )}
        <p className="uppercase">Sucursal: {sale.branchId || 'Principal'}</p>
        <p className="font-semibold uppercase">Cliente: {sale.customer?.name ?? 'Consumidor Final'}</p>
      </div>
      <Separator className="my-2" />
      {/* Lo que se financió: el documento que firma el cliente debe decirlo. */}
      {sale.items.length > 0 && (
        <>
          <div className="text-xs space-y-1 py-1">
            <p className="font-semibold uppercase">Artículos financiados</p>
            {sale.items.map((item) => {
              const price = item.customPrice ?? item.product.price;
              return (
                <div key={item.cartItemId} className="flex justify-between gap-2">
                  <span>{formatLineQty(item)} x {item.product.name}</span>
                  <span className="whitespace-nowrap">{formatCurrency(price * item.quantity)}</span>
                </div>
              );
            })}
            {!sale.itbisIncluded && sale.itbisAmount > 0 && (
              <div className="flex justify-between gap-2">
                <span>ITBIS</span>
                <span className="whitespace-nowrap">{formatCurrency(sale.itbisAmount)}</span>
              </div>
            )}
            {!!sale.propinaLegal && !propinaDentroDelPrecio(sale) && (
              <div className="flex justify-between gap-2">
                <span>Propina legal (10 %)</span>
                <span className="whitespace-nowrap">{formatCurrency(sale.propinaLegal)}</span>
              </div>
            )}
          </div>
          <Separator className="my-2" />
        </>
      )}
      <div className="text-xs space-y-1 py-1">
        <div className="flex justify-between">
          <span>Total de la venta:</span>
          <span>{formatCurrency(sale.total)}</span>
        </div>
        <div className="flex justify-between">
          <span>Abono inicial:</span>
          <span>{formatCurrency(fin?.downPayment ?? 0)}</span>
        </div>
        {refinancedAt && (
          <>
            <div className="flex justify-between">
              <span>Plan anterior: pagado</span>
              <span>{formatCurrency(previousPlanPaid)}</span>
            </div>
            <div className="flex justify-between">
              <span>Capital del plan nuevo:</span>
              <span>{formatCurrency(fin?.principal ?? 0)}</span>
            </div>
          </>
        )}
        <div className="flex justify-between">
          <span>{fin?.interestMode === 'per_installment' ? 'Tasa de interés por cuota:' : 'Tasa de interés mensual:'}</span>
          <span>{fin?.interestRate ?? 0}%</span>
        </div>
        {fin?.lateFeeRate != null && (
          <div className="flex justify-between">
            <span>Mora por cuota vencida:</span>
            <span>{fin.lateFeeRate}%</span>
          </div>
        )}
        <div className="flex justify-between font-semibold">
          <span>Total a pagar (con intereses):</span>
          <span>{formatCurrency(fin?.totalWithInterest ?? sale.total)}</span>
        </div>
        <div className="flex justify-between">
          <span>Cantidad de cuotas:</span>
          <span>{rows.length} ({FREQUENCY_LABEL[frequency]})</span>
        </div>
      </div>
      <Separator className="my-2" />
      <table className="w-full text-xs">
        <thead>
          <tr className="border-b border-dashed border-foreground/50 text-left">
            <th className="py-1 font-semibold">No.</th>
            <th className="py-1 font-semibold">Vence</th>
            <th className="py-1 font-semibold text-right">Monto</th>
          </tr>
        </thead>
        <tbody>
          {filas.mostrar.map((cuota) => (
            <tr key={cuota.number} className="border-b border-dotted border-foreground/20">
              <td className="py-1">{cuota.number}</td>
              <td className="py-1">{cuota.dueDate.toLocaleDateString('es-DO')}</td>
              <td className="py-1 text-right">
                {formatCurrency(cuota.amount)}
                {cuota.status === 'paid' && ' ✓'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {filas.restantes > 0 && rows.length > 0 && (
        <p className="text-xs pt-1">
          … y {filas.restantes} cuotas más. Última: {rows[rows.length - 1].dueDate.toLocaleDateString('es-DO')}
        </p>
      )}
      {/* Una debajo de la otra: lado a lado, en un ticket de 80 mm, cada firma
          quedaba en menos de la mitad del ancho y no cabía. */}
      <div className="pt-10 flex flex-col gap-10 text-xs text-center">
        <div className="border-t border-foreground/60 pt-1">Firma del Cliente</div>
        <div className="border-t border-foreground/60 pt-1">Por {profile.name}</div>
      </div>
      {profile.receiptFooter && (
        <p className="text-xs text-center text-muted-foreground pt-4">{profile.receiptFooter}</p>
      )}
    </div>
  );
}
