import { Suspense } from 'react';
import type { Metadata } from 'next';
import ReservarClient from './reservar-client';

export const metadata: Metadata = { title: 'Reserva tu habitación' };

export default function ReservarPage() {
  return (
    <Suspense>
      <ReservarClient />
    </Suspense>
  );
}
