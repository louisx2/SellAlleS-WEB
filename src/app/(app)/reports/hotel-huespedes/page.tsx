'use client';

import * as React from 'react';
import type { DateRange } from 'react-day-picker';
import { format } from 'date-fns';
import { es } from 'date-fns/locale';
import { useReactToPrint } from 'react-to-print';
import { Loader2, Printer, Users } from 'lucide-react';
import { PageHeader } from '@/components/page-header';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ExportButton } from '@/components/reports/export-button';
import { FiltroPeriodo, rangoMesActual, useFiltroSucursal } from '@/components/reports/filtro-periodo';
import { useAuth } from '@/context/auth-provider';
import { useBranches } from '@/context/branch-provider';
import { useCompanyProfile } from '@/context/company-profile-provider';
import { usePermission } from '@/hooks/use-permission';
import { diaDe, fechaYHora, filasDelRegistro, horaDe, sumarDias } from '@/lib/hotel-reservas';
import { isReportVisible, unionPermissions } from '@/lib/permissions';
import { supabase } from '@/lib/supabase/client';
import { rowToHotelRoom, rowToHotelStay } from '@/lib/supabase/mappers';
import { fetchAllRows } from '@/lib/supabase/paginate';

type Fila = ReturnType<typeof filasDelRegistro>[number];

const llave = (f: Fila) => `${f.habitacion}-${f.estadia}-${f.entrada.getTime()}`;
const o = (texto: string) => texto || '—';

export default function HotelHuespedesReportPage() {
  const veHotel = usePermission('hotel', 'view');
  const { appUser } = useAuth();
  // Pide las dos cosas: ver Hotel y tener el reporte en el rol.
  const puedeVer = veHotel && !!appUser && (appUser.isSuperAdmin || isReportVisible(
    unionPermissions([{ permissions: appUser.baseRolePermissions }, ...(appUser.customRoles ?? [])]),
    'hotel-huespedes',
  ));
  const { branches } = useBranches();
  const { profile } = useCompanyProfile();
  const [rango, setRango] = React.useState<DateRange | undefined>(rangoMesActual);
  const { branchId, setBranchId, esAdmin } = useFiltroSucursal();
  const [filas, setFilas] = React.useState<Fila[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const hojaRef = React.useRef<HTMLDivElement>(null);
  // La página con nombre le gana al margen 0 que globals.css pone a todo lo que se imprime.
  const imprimir = useReactToPrint({
    content: () => hojaRef.current,
    pageStyle: '@page registro { size: letter landscape; margin: 1.2cm; } .registro-huespedes { page: registro; color: #000; }',
  });

  const desde = rango?.from && !isNaN(rango.from.getTime()) ? rango.from : undefined;
  const hasta = rango?.to && !isNaN(rango.to.getTime()) ? rango.to : desde;
  // Los días elegidos, contados en la hora de RD.
  const primerDia = desde ? format(desde, 'yyyy-MM-dd') : null;
  const ultimoDia = hasta ? format(hasta, 'yyyy-MM-dd') : null;
  // Los números y nombres de habitación se repiten de una sucursal a otra.
  const conSucursal = branchId === 'all' && branches.length > 1;

  React.useEffect(() => {
    // Al cambiar el período o la sucursal no se queda nada de lo anterior a la vista.
    setFilas([]);
    if (!puedeVer || !primerDia || !ultimoDia || !branchId) {
      setError(null); setLoading(false); return;
    }
    let cancelado = false;
    setLoading(true);
    setError(null);
    const inicio = `${primerDia}T00:00:00-04:00`;
    const fin = `${sumarDias(ultimoDia, 1)}T00:00:00-04:00`;
    (async () => {
      const [estadias, habitaciones] = await Promise.all([
        // Las que se cruzan con el período: entraron antes de que acabe y salieron después de que
        // empiece, o siguen en casa.
        fetchAllRows<any>((ini, hastaFila) => {
          let q = supabase
            .from('hotel_stays')
            .select('*')
            .neq('status', 'void')
            .lt('checked_in_at', fin)
            .or(`status.eq.in_house,checked_out_at.gt."${inicio}"`)
            .order('checked_in_at')
            .order('id')
            .range(ini, hastaFila);
          if (branchId !== 'all') q = q.eq('branch_id', branchId);
          return q as any;
        }),
        fetchAllRows<any>((ini, hastaFila) => {
          let q = supabase.from('hotel_rooms').select('*').order('id').range(ini, hastaFila);
          if (branchId !== 'all') q = q.eq('branch_id', branchId);
          return q as any;
        }),
      ]);
      const sucursal = new Map(branches.map((b) => [b.id, b.name]));
      const porId = new Map(habitaciones.map((r) => {
        const h = rowToHotelRoom(r);
        return [h.id, conSucursal ? { ...h, name: `${h.name} · ${sucursal.get(r.branch_id) ?? ''}` } : h] as const;
      }));
      return filasDelRegistro(estadias.map(rowToHotelStay), porId, new Date());
    })()
      .then((f) => { if (!cancelado) setFilas(f); })
      .catch(() => {
        if (cancelado) return;
        setFilas([]);
        setError('No se pudo cargar el registro. Cambia el período o vuelve a intentarlo en un momento.');
      })
      .finally(() => { if (!cancelado) setLoading(false); });
    return () => { cancelado = true; };
  }, [puedeVer, primerDia, ultimoDia, branchId, branches, conSucursal]);

  const listo = !loading && !error;
  const nombreSucursal = branchId === 'all' && branches.length > 1
    ? 'Todas las sucursales'
    : branches.find((b) => b.id === (branchId === 'all' ? branches[0]?.id : branchId))?.name ?? '';
  const periodo = desde && hasta
    ? `${format(desde, 'd LLL y', { locale: es })} – ${format(hasta, 'd LLL y', { locale: es })}`
    : '';

  if (!puedeVer) {
    return (
      <div className="space-y-6">
        <PageHeader title="Registro de huéspedes" />
        <Card><CardContent className="py-10 text-center text-sm text-muted-foreground">
          Tu rol no permite ver los datos de los huéspedes.
        </CardContent></Card>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <PageHeader title="Registro de huéspedes" />
        {/* Debajo del título: al lado no caben en el teléfono. */}
        <div className="flex flex-wrap items-center gap-2">
          <FiltroPeriodo rango={rango} onRango={setRango} branchId={branchId} onBranch={setBranchId} esAdmin={esAdmin} />
          <Button variant="outline" size="sm" onClick={imprimir} disabled={!listo || filas.length === 0}>
            <Printer className="mr-2 h-4 w-4" />
            Imprimir
          </Button>
          <ExportButton
            filename="registro-de-huespedes"
            label="Exportar"
            rows={listo ? filas : []}
            columns={[
              { header: 'Estadía', value: (f) => f.estadia },
              { header: 'Habitación', value: (f) => f.habitacion },
              { header: 'Huésped', value: (f) => f.huesped },
              { header: 'Documento', value: (f) => f.documento },
              { header: 'Nacionalidad', value: (f) => f.nacionalidad },
              { header: 'Teléfono', value: (f) => f.telefono },
              { header: 'Acompañantes', value: (f) => f.acompanantes },
              { header: 'Placa', value: (f) => f.placa },
              // Con el año: un período puede cruzar de un año a otro.
              { header: 'Entrada', value: (f) => `${diaDe(f.entrada)} ${horaDe(f.entrada)}` },
              { header: 'Salida', value: (f) => f.salida },
            ]}
          />
        </div>
      </div>

      {error && (
        <Card><CardContent role="alert" className="py-6 text-center text-sm text-destructive">{error}</CardContent></Card>
      )}

      {!error && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2"><Users className="h-5 w-5" /><span>Quién se quedó</span></CardTitle>
            <CardDescription>
              Las estadías que tocan este período, por hora de entrada. Las anuladas no salen.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {loading ? (
              <div className="flex items-center justify-center py-10"><Loader2 className="h-6 w-6 animate-spin" /></div>
            ) : filas.length === 0 ? (
              <p className="py-10 text-center text-sm text-muted-foreground">No hubo huéspedes en este período.</p>
            ) : (
              <>
                {/* En el teléfono, una tarjeta por estadía. */}
                <ul className="divide-y md:hidden">
                  {filas.map((f) => (
                    <li key={llave(f)} className="space-y-1 py-3 text-sm">
                      <p className="break-words font-medium">{o(f.huesped)}</p>
                      <p className="break-words text-xs text-muted-foreground">Habitación {o(f.habitacion)} · Estadía {f.estadia}</p>
                      <p className="break-words">
                        {[f.documento, f.nacionalidad, f.telefono, f.placa && `Placa ${f.placa}`].filter(Boolean).join(' · ')}
                      </p>
                      {f.acompanantes && <p className="break-words"><span className="text-muted-foreground">Acompañantes:</span> {f.acompanantes}</p>}
                      <p><span className="text-muted-foreground">Entrada:</span> {fechaYHora(f.entrada)}</p>
                      <p><span className="text-muted-foreground">Salida:</span> {f.salida}</p>
                    </li>
                  ))}
                </ul>
                <div className="hidden overflow-x-auto md:block">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Habitación</TableHead>
                        <TableHead>Huésped</TableHead>
                        <TableHead>Documento</TableHead>
                        <TableHead>Nacionalidad</TableHead>
                        <TableHead>Teléfono</TableHead>
                        <TableHead>Acompañantes</TableHead>
                        <TableHead>Placa</TableHead>
                        <TableHead>Entrada</TableHead>
                        <TableHead>Salida</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {filas.map((f) => (
                        <TableRow key={llave(f)}>
                          <TableCell className="min-w-[6rem] break-words font-medium">
                            {o(f.habitacion)}
                            <p className="text-xs font-normal text-muted-foreground">Estadía {f.estadia}</p>
                          </TableCell>
                          <TableCell className="min-w-[9rem] break-words">{o(f.huesped)}</TableCell>
                          <TableCell>{o(f.documento)}</TableCell>
                          <TableCell>{o(f.nacionalidad)}</TableCell>
                          <TableCell className="whitespace-nowrap">{o(f.telefono)}</TableCell>
                          <TableCell className="min-w-[10rem] break-words">{o(f.acompanantes)}</TableCell>
                          <TableCell>{o(f.placa)}</TableCell>
                          <TableCell className="whitespace-nowrap">{fechaYHora(f.entrada)}</TableCell>
                          <TableCell className="min-w-[8rem]">{f.salida}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              </>
            )}
          </CardContent>
        </Card>
      )}

      {/* La hoja que se imprime: sola, sin el menú ni los botones. */}
      <div className="hidden">
        <div ref={hojaRef} className="registro-huespedes bg-white text-black">
          <h1 className="text-lg font-bold">Registro de huéspedes</h1>
          <p className="text-xs">{[profile.name, nombreSucursal].filter(Boolean).join(' · ')}</p>
          <p className="mb-3 text-xs">Período: {periodo}</p>
          <table className="w-full border-collapse text-[10px] leading-tight">
            <thead>
              <tr>
                {['Estadía', 'Habitación', 'Huésped', 'Documento', 'Nacionalidad', 'Teléfono', 'Acompañantes', 'Placa', 'Entrada', 'Salida'].map((t) => (
                  <th key={t} className="border border-black p-1 text-left">{t}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {filas.map((f) => (
                <tr key={llave(f)} className="break-inside-avoid align-top">
                  {[f.estadia, f.habitacion, f.huesped, f.documento, f.nacionalidad, f.telefono, f.acompanantes, f.placa, fechaYHora(f.entrada), f.salida]
                    .map((v, i) => <td key={i} className="border border-black p-1">{v}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
