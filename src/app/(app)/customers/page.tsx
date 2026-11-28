'use client';

import { useMemo } from 'react';
import { PageHeader } from '@/components/page-header';
import { CustomerDataTable } from '@/components/customers/customer-data-table';
import { buildCustomerColumns } from '@/components/customers/customer-columns';
import { CustomerDialog } from '@/components/customers/customer-dialog';
import { Button } from '@/components/ui/button';
import { PlusCircle } from 'lucide-react';
import { useCustomers } from '@/context/customer-provider';
import { useClientesEstrella } from '@/hooks/use-clientes-estrella';

export default function CustomersPage() {
  const { customers } = useCustomers();
  // La estrella: los que más compraron en la sucursal activa en los últimos 90
  // días. El ranking completo, de cualquier rango y sucursal, está en Reportes.
  const estrellas = useClientesEstrella();
  const columns = useMemo(() => buildCustomerColumns(estrellas), [estrellas]);

  return (
    <div>
      <PageHeader title="Administrar Clientes">
        <CustomerDialog>
          <Button>
            <PlusCircle className="mr-2 h-4 w-4" />
            Añadir Cliente
          </Button>
        </CustomerDialog>
      </PageHeader>
      <CustomerDataTable columns={columns} data={customers} />
    </div>
  );
}
