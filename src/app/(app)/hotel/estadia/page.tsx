import { Suspense } from 'react';
import { EstadiaClient } from './estadia-client';

// useSearchParams exige un Suspense en la exportación estática.
export default function EstadiaPage() {
  return (
    <Suspense>
      <EstadiaClient />
    </Suspense>
  );
}
