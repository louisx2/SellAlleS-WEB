import { Suspense } from 'react';
import CocinaClient from './cocina-client';

export default function CocinaPage() {
  return (
    <Suspense>
      <CocinaClient />
    </Suspense>
  );
}
