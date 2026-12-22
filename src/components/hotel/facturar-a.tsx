'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { CustomerSearchDialog } from '@/components/pos/customer-search-dialog';
import type { Customer } from '@/lib/types';

/** «Facturar a nombre de»: no es el huésped, puede ser su empresa. Sin nadie, consumidor final. */
export function FacturarA({ cliente, onCliente }: { cliente: Customer | null; onCliente: (c: Customer | null) => void }) {
  const [buscando, setBuscando] = useState(false);
  return (
    <div className="space-y-1.5">
      <p className="text-sm font-medium leading-none">Facturar a nombre de</p>
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-3">
        <div className="min-w-0">
          <p className="break-words text-sm">{cliente ? cliente.name : 'Consumidor final'}</p>
          {cliente?.rnc && <p className="text-xs text-muted-foreground">RNC o cédula: {cliente.rnc}</p>}
        </div>
        <div className="flex gap-2">
          {cliente && <Button type="button" variant="ghost" size="sm" onClick={() => onCliente(null)}>Quitar</Button>}
          <Button type="button" variant="outline" size="sm" onClick={() => setBuscando(true)}>
            {cliente ? 'Cambiar' : 'Escoger cliente'}
          </Button>
        </div>
      </div>
      <CustomerSearchDialog
        isOpen={buscando} onOpenChange={setBuscando}
        onCustomerSelected={(c) => { onCliente(c); setBuscando(false); }}
      />
    </div>
  );
}
