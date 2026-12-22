import { Suspense } from 'react';
import { ReservaClient } from './reserva-client';

// useSearchParams exige un Suspense en la exportación estática.
export default function ReservaPage() {
  return (
    <Suspense>
      <ReservaClient />
    </Suspense>
  );
}
