'use client';

import * as React from 'react';
import type { DateRange } from 'react-day-picker';
import { format } from 'date-fns';
import { BedDouble, Loader2, Tag } from 'lucide-react';
import { PageHeader } from '@/components/page-header';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ExportButton } from '@/components/reports/export-button';
import { FiltroPeriodo, rangoMesActual, useFiltroSucursal } from '@/components/reports/filtro-periodo';
import { useAuth } from '@/context/auth-provider';
import { useBranches } from '@/context/branch-provider';
import { useModules } from '@/context/modules-provider';
import { usePermission } from '@/hooks/use-permission';
import {
  formasVisibles, resumenDeOcupacion, textoDeDias, textoDeDuracion, textoDePorcentaje,
  type DatosDeOcupacion, type FilaDeTarifa, type FormasVisibles,
} from '@/lib/hotel-ocupacion';
import { isReportVisible, unionPermissions } from '@/lib/permissions';
import { supabase } from '@/lib/supabase/client';
import { defaultHotelSettings, rowToHotelSettings } from '@/lib/supabase/mappers';
import { cn, formatCurrency } from '@/lib/utils';

type Lectura = { datos: DatosDeOcupacion; formas: FormasVisibles };

const enForma = (f: FilaDeTarifa) => (f.forma === 'night' ? 'Por noche' : 'Por horas');

export default function HotelOcupacionReportPage() {
  const veHotel = usePermission('hotel', 'view');
  const { appUser } = useAuth();
  // Pide las dos cosas: ver Hotel y tener el reporte en el rol.
  const puedeVer = veHotel && !!appUser && (appUser.isSuperAdmin || isReportVisible(
    unionPermissions([{ permissions: appUser.baseRolePermissions }, ...(appUser.customRoles ?? [])]),
    'hotel-ocupacion',
  ));
  const { isModuleEnabled, loading: cargandoModulos } = useModules();
  const conHotel = isModuleEnabled('hotel');
  const { branches, loading: cargandoSucursales } = useBranches();
  const cargando = cargandoModulos || cargandoSucursales;
  const [rango, setRango] = React.useState<DateRange | undefined>(rangoMesActual);
  const { branchId, setBranchId, esAdmin } = useFiltroSucursal();
  const [lectura, setLectura] = React.useState<Lectura | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);

  const desde = rango?.from && !isNaN(rango.from.getTime()) ? rango.from : undefined;
  const hasta = rango?.to && !isNaN(rango.to.getTime()) ? rango.to : desde;
  // Los días elegidos; la base los cuenta en la hora de RD.
  const primerDia = desde ? format(desde, 'yyyy-MM-dd') : null;
  const ultimoDia = hasta ? format(hasta, 'yyyy-MM-dd') : null;
  // Los nombres de tipo y de tarifa se repiten de una sucursal a otra.
  const conSucursal = branchId === 'all' && branches.length > 1;
  const sucursal = new Map(branches.map((b) => [b.id, b.name]));
  const deSucursal = (id: string) => sucursal.get(id) ?? '';

  React.useEffect(() => {
    // Al cambiar el período o la sucursal no se queda nada de lo anterior a la vista.
    setLectura(null);
    // Todavía no se sabe qué leer: sigue el indicador.
    if (cargando) { setLoading(true); return; }
    const ids = branchId === 'all' ? branches.map((b) => b.id) : [branchId];
    if (!puedeVer || !conHotel || !primerDia || !ultimoDia || !branchId || ids.length === 0) {
      setError(null); setLoading(false); return;
    }
    let cancelado = false;
    setLoading(true);
    setError(null);
    (async () => {
      const [ocupacion, ajustes] = await Promise.all([
        supabase.rpc('hotel_ocupacion', { p_branches: ids, p_desde: primerDia, p_hasta: ultimoDia }),
        supabase.from('hotel_settings').select('*').in('branch_id', ids),
      ]);
      if (ocupacion.error) throw ocupacion.error;
      if (ajustes.error) throw ajustes.error;
      const datos = ocupacion.data as DatosDeOcupacion;
      return { datos, formas: formasVisibles(datos, (ajustes.data ?? []).map(rowToHotelSettings), defaultHotelSettings('')) };
    })()
      .then((l) => { if (!cancelado) setLectura(l); })
      .catch((e) => {
        if (cancelado) return;
        setLectura(null);
        // Lo que la base dice a propósito (P0001) ya está escrito para quien lo lee.
        setError(e?.code === 'P0001' ? e.message : 'No se pudo cargar la ocupación. Cambia el período o vuelve a intentarlo en un momento.');
      })
      .finally(() => { if (!cancelado) setLoading(false); });
    return () => { cancelado = true; };
  }, [puedeVer, cargando, conHotel, primerDia, ultimoDia, branchId, branches]);

  const resumen = React.useMemo(() => (lectura ? resumenDeOcupacion(lectura.datos) : null), [lectura]);
  // Mientras no hay datos se enseñan las dos formas, con «—».
  const formas = lectura?.formas ?? { noche: true, horas: true };
  const tipos = resumen?.tipos ?? [];
  const tarifas = resumen?.tarifas ?? [];

  if (!puedeVer) {
    return (
      <div className="space-y-6">
        <PageHeader title="Ocupación del hotel" />
        <Card><CardContent className="py-10 text-center text-sm text-muted-foreground">
          Tu rol no permite ver la ocupación.
        </CardContent></Card>
      </div>
    );
  }

  const cifra = (titulo: string, valor: string | number | undefined, detalle?: string) => (
    <Card>
      <CardHeader className="pb-2"><CardDescription>{titulo}</CardDescription></CardHeader>
      <CardContent>
        <div className="break-words text-2xl font-bold">{valor ?? '—'}</div>
        {detalle && <p className="mt-1 text-xs text-muted-foreground">{detalle}</p>}
      </CardContent>
    </Card>
  );

  const duracion = resumen ? textoDeDuracion(resumen, formas) : undefined;

  /** Lo que va en una tabla cuando no hay renglones que enseñar. */
  const sinRenglones = (vacio: string) => (
    loading ? (
      <div className="flex items-center justify-center py-10"><Loader2 className="h-6 w-6 animate-spin" /></div>
    ) : (
      <p className="py-10 text-center text-sm text-muted-foreground">
        {!primerDia || !ultimoDia ? 'Escoge un período.' : lectura?.datos.dias === 0 ? 'Ese período todavía no ha llegado.' : vacio}
      </p>
    )
  );

  return (
    <div className="space-y-6">
      <div>
        <PageHeader title="Ocupación del hotel" />
        {/* Debajo del título: al lado no caben en el teléfono. */}
        <FiltroPeriodo rango={rango} onRango={setRango} branchId={branchId} onBranch={setBranchId} esAdmin={esAdmin} />
      </div>

      {error && (
        <Card><CardContent role="alert" className="py-6 text-center text-sm text-destructive">{error}</CardContent></Card>
      )}

      {!error && (
        <>
          <div className={cn('grid gap-4 sm:grid-cols-2 lg:grid-cols-3', formas.noche && formas.horas ? 'xl:grid-cols-5' : 'xl:grid-cols-4')}>
            {cifra('Ocupación', resumen ? textoDePorcentaje(resumen.ocupacion) : undefined, resumen ? textoDeDias(resumen.tipos) : undefined)}
            {formas.noche && cifra('Noches vendidas', resumen?.noches)}
            {formas.horas && cifra('Alquileres por horas', resumen?.alquileres)}
            {cifra('Duración media', duracion?.cifra, duracion?.detalle)}
            {cifra('Ingreso', resumen ? formatCurrency(resumen.ingreso) : undefined)}
          </div>

          <p className="text-sm text-muted-foreground">
            Una habitación cuenta como ocupada el día que tuvo a alguien, aunque se alquilara varias veces. El ingreso es solo de la habitación y el tiempo extra: sin ITBIS, sin el 10 % y sin productos ni Restaurante. Los días que no han llegado no cuentan. Quien sale hoy no ocupa el día de hoy.
          </p>

          <Card>
            <CardHeader>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <CardTitle className="flex items-center gap-2"><BedDouble className="h-5 w-5" /><span>Por tipo de habitación</span></CardTitle>
                <ExportButton
                  filename="ocupacion-por-tipo"
                  label="Exportar"
                  rows={tipos}
                  columns={[
                    ...(conSucursal ? [{ header: 'Sucursal', value: (f: (typeof tipos)[number]) => deSucursal(f.branchId) }] : []),
                    { header: 'Tipo', value: (f) => f.tipo },
                    { header: 'Habitaciones', value: (f) => f.habitaciones },
                    { header: 'Ocupación (%)', value: (f) => f.ocupacion ?? '' },
                    ...(formas.noche ? [{ header: 'Noches', value: (f: (typeof tipos)[number]) => f.noches }] : []),
                    ...(formas.horas ? [{ header: 'Alquileres', value: (f: (typeof tipos)[number]) => f.alquileres }] : []),
                    { header: 'Ingreso', value: (f) => f.ingreso },
                  ]}
                />
              </div>
            </CardHeader>
            <CardContent>
              {tipos.length === 0 ? sinRenglones('No hay habitaciones que contar en este período.') : (
                <>
                  {/* En el teléfono, una tarjeta por tipo. */}
                  <ul className="divide-y md:hidden">
                    {tipos.map((f) => (
                      <li key={f.tipoId} className="space-y-1 py-3 text-sm">
                        <p className="break-words font-medium">{f.tipo}</p>
                        {conSucursal && <p className="break-words text-xs text-muted-foreground">{deSucursal(f.branchId)}</p>}
                        <p><span className="text-muted-foreground">Habitaciones:</span> {f.habitaciones}</p>
                        <p><span className="text-muted-foreground">Ocupación:</span> {textoDePorcentaje(f.ocupacion)}</p>
                        {formas.noche && <p><span className="text-muted-foreground">Noches:</span> {f.noches}</p>}
                        {formas.horas && <p><span className="text-muted-foreground">Alquileres:</span> {f.alquileres}</p>}
                        <p><span className="text-muted-foreground">Ingreso:</span> {formatCurrency(f.ingreso)}</p>
                      </li>
                    ))}
                  </ul>
                  <div className="hidden overflow-x-auto md:block">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Tipo</TableHead>
                          <TableHead className="text-right">Habitaciones</TableHead>
                          <TableHead className="text-right">Ocupación</TableHead>
                          {formas.noche && <TableHead className="text-right">Noches</TableHead>}
                          {formas.horas && <TableHead className="text-right">Alquileres</TableHead>}
                          <TableHead className="text-right">Ingreso</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {tipos.map((f) => (
                          <TableRow key={f.tipoId}>
                            <TableCell className="min-w-[8rem] break-words font-medium">
                              {f.tipo}
                              {conSucursal && <p className="text-xs font-normal text-muted-foreground">{deSucursal(f.branchId)}</p>}
                            </TableCell>
                            <TableCell className="text-right">{f.habitaciones}</TableCell>
                            <TableCell className="whitespace-nowrap text-right">{textoDePorcentaje(f.ocupacion)}</TableCell>
                            {formas.noche && <TableCell className="text-right">{f.noches}</TableCell>}
                            {formas.horas && <TableCell className="text-right">{f.alquileres}</TableCell>}
                            <TableCell className="whitespace-nowrap text-right">{formatCurrency(f.ingreso)}</TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                </>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <CardTitle className="flex items-center gap-2"><Tag className="h-5 w-5" /><span>Por tarifa</span></CardTitle>
                <ExportButton
                  filename="ocupacion-por-tarifa"
                  label="Exportar"
                  rows={tarifas}
                  columns={[
                    ...(conSucursal ? [{ header: 'Sucursal', value: (f: FilaDeTarifa) => deSucursal(f.branchId) }] : []),
                    { header: 'Tarifa', value: (f) => f.tarifa },
                    { header: 'Tipo', value: (f) => f.tipo },
                    { header: 'Forma', value: enForma },
                    { header: 'Estadías', value: (f) => f.estadias },
                    { header: 'Ingreso', value: (f) => f.ingreso },
                  ]}
                />
              </div>
            </CardHeader>
            <CardContent>
              {tarifas.length === 0 ? sinRenglones('Ninguna tarifa tuvo estadías ni ingreso en este período.') : (
                <>
                  <ul className="divide-y md:hidden">
                    {tarifas.map((f) => (
                      <li key={f.rateId} className="space-y-1 py-3 text-sm">
                        <p className="break-words font-medium">{f.tarifa}</p>
                        <p className="break-words text-xs text-muted-foreground">
                          {[f.tipo, enForma(f), conSucursal && deSucursal(f.branchId)].filter(Boolean).join(' · ')}
                        </p>
                        <p><span className="text-muted-foreground">Estadías:</span> {f.estadias}</p>
                        <p><span className="text-muted-foreground">Ingreso:</span> {formatCurrency(f.ingreso)}</p>
                      </li>
                    ))}
                  </ul>
                  <div className="hidden overflow-x-auto md:block">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Tarifa</TableHead>
                          <TableHead>Tipo</TableHead>
                          <TableHead>Forma</TableHead>
                          <TableHead className="text-right">Estadías</TableHead>
                          <TableHead className="text-right">Ingreso</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {tarifas.map((f) => (
                          <TableRow key={f.rateId}>
                            <TableCell className="min-w-[8rem] break-words font-medium">
                              {f.tarifa}
                              {conSucursal && <p className="text-xs font-normal text-muted-foreground">{deSucursal(f.branchId)}</p>}
                            </TableCell>
                            <TableCell className="min-w-[8rem] break-words">{f.tipo}</TableCell>
                            <TableCell className="whitespace-nowrap">{enForma(f)}</TableCell>
                            <TableCell className="text-right">{f.estadias}</TableCell>
                            <TableCell className="whitespace-nowrap text-right">{formatCurrency(f.ingreso)}</TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                </>
              )}
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
