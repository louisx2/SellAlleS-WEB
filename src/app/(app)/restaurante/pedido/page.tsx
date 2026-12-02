import { Suspense } from 'react';
import PedidoClient from './pedido-client';

export default function PedidoPage() {
  return (
    <Suspense>
      <PedidoClient />
    </Suspense>
  );
}
