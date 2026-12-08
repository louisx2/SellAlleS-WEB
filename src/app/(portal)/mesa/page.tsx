import { Suspense } from 'react';
import MesaClient from './mesa-client';

export default function MesaPage() {
  return (
    <Suspense>
      <MesaClient />
    </Suspense>
  );
}
