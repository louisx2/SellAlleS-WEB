import { TEXTO_DE_PETICION, type EstadoDePeticion, type HotelDelEnlace, type PeticionDelEnlace } from '@/lib/hotel-enlace';
import { Detalle, textoDelDeposito } from './tipo-libre';

const COLOR: Record<EstadoDePeticion, string> = {
  'por-confirmar': 'bg-amber-50 text-amber-800',
  confirmada: 'bg-emerald-50 text-emerald-800',
  'en-el-hotel': 'bg-emerald-50 text-emerald-800',
  rechazada: 'bg-red-50 text-red-800',
  cancelada: 'bg-slate-100 text-slate-700',
  vencida: 'bg-slate-100 text-slate-700',
};

/** Las que ya no van a ser una reserva. */
const CERRADAS: EstadoDePeticion[] = ['rechazada', 'cancelada', 'vencida'];

/** Lo que se pidió desde este teléfono. Sin peticiones no sale, salvo que haya un `aviso` que dar:
 *  se envió una y todavía no se sabe si llegó. */
export function MisPeticiones({ peticiones, hotel, aviso }: { peticiones: PeticionDelEnlace[]; hotel: HotelDelEnlace; aviso: string }) {
  if (peticiones.length === 0 && !aviso) return null;
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <h2 className="text-lg font-semibold">Tus peticiones</h2>
      {aviso && <p role="status" className="mt-1 text-sm text-amber-800">{aviso}</p>}
      <ul className="divide-y divide-slate-100">
        {peticiones.map((p) => {
          const deposito = textoDelDeposito(p, hotel);
          return (
            <li key={p.numero} className="space-y-1 break-words py-3 text-sm text-slate-600 last:pb-0">
              <p className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                <span className="text-base font-medium text-slate-900">Reserva n.º {p.numero}</span>
                <span className={`rounded-full px-2.5 py-0.5 font-medium ${COLOR[p.estado]}`}>{TEXTO_DE_PETICION[p.estado]}</span>
              </p>
              {p.estado === 'por-confirmar' && <p>El hotel todavía no la ha confirmado. Cuando responda, lo verás aquí.</p>}
              {p.motivo && <p className="text-slate-900">Motivo: {p.motivo}</p>}
              {CERRADAS.includes(p.estado) && <p>Puedes pedir otra fecha o comunicarte con el hotel.</p>}
              <p>{p.tipo} · {p.tarifa}</p>
              <Detalle de={p} hotel={hotel} />
              {deposito && (
                <p>
                  Depósito: {deposito} · {p.depositoRecibido ? 'Recibido' : 'Por entregar'}
                  {!p.depositoRecibido && <span className="block">El hotel te contactará para coordinarlo.</span>}
                </p>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
