'use client';

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { PasswordInput } from '@/components/ui/password-input';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { useToast } from '@/hooks/use-toast';
import { useAuth } from '@/context/auth-provider';
import { supabase, cabeceraImpersonacionHorneada } from '@/lib/supabase/client';
import { administrarEcf } from '@/lib/ecf-client';
import { PLANES_MSELLER, type PlanMseller } from '@/lib/ecf-planes';
import {
  ECF_AMBIENTES, ECF_AMBIENTE_NOMBRE, ECF_ESTADO_CONFIG_NOMBRE,
  avisoPruebaSinMarca, certificadoPorVencer, diasParaVencer, fechaDMA,
  type AmbienteEcf, type EstadoEcfConfig,
} from '@/lib/ecf';
import { COLUMNAS_SECUENCIA, hayEVigente, type NcfSequenceRow } from '@/lib/ncf-secuencias';
import { useModules } from '@/context/modules-provider';
import { EcfSecuenciasSection } from '@/components/admin/ecf-secuencias-section';
import { formatCedulaOrRnc } from '@/lib/format';
import { cn } from '@/lib/utils';
import { AlertTriangle, CheckCircle2, Loader2, XCircle } from 'lucide-react';

interface EcfConfigDialogProps {
  companyId: string | null;
  companyName: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

// Lo que la base guarda en ecf_config y que el formulario no escribe: el estado
// solo cambia con ecf_cambiar_estado (que comprueba que todo esté listo) y la
// marca de conexión solo la pone ecf-admin al probar.
interface ConfigGuardada {
  estado: EstadoEcfConfig;
  ambiente: AmbienteEcf;
  conexion_probada_at: string | null;
  activada_at: string | null;
}

interface CredencialGuardada {
  ambiente: AmbienteEcf;
  email: string;
  updated_at: string;
}

// El formulario guarda todo como texto; se convierte al guardar.
interface FormEcf {
  rnc: string;
  razonSocial: string;
  nombreComercial: string;
  direccion: string;
  ambiente: AmbienteEcf;
  plan: PlanMseller;
  cupoComprobantes: string;
  cupoRequests: string;
  minutos: string;
  certificadoVence: string;
}

const PLANES = Object.keys(PLANES_MSELLER) as PlanMseller[];

const ESTADOS: { valor: EstadoEcfConfig; boton: string }[] = [
  { valor: 'preparacion', boton: 'Preparación' },
  { valor: 'activa', boton: 'Activa' },
  { valor: 'suspendida', boton: 'Suspendida' },
];

const ESTADO_VARIANT: Record<EstadoEcfConfig, 'default' | 'secondary' | 'destructive'> = {
  preparacion: 'secondary',
  activa: 'default',
  suspendida: 'destructive',
};

const COLUMNAS_CONFIG =
  'estado, ambiente, rnc_emisor, razon_social, nombre_comercial, direccion, plan, cupo_comprobantes, cupo_requests, minutos_entre_consultas, certificado_vence, conexion_probada_at, activada_at';

const numero = (n: number) => n.toLocaleString('es-DO');

const fechaHora = (s: string) =>
  new Date(s).toLocaleString('es-DO', {
    day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
  });

// La hora en es-DO ya termina en "p. m." / "a. m.": al cerrar la oración no se
// le agrega otro punto (salía "08:32 p. m..").
const finDeOracion = (s: string) => (s.endsWith('.') ? s : `${s}.`);

const etiquetaAmbiente = (a: AmbienteEcf) => `${ECF_AMBIENTE_NOMBRE[a]} (${a})`;

// Los cupos que trae el plan: se copian al formulario al elegirlo.
const cuposDelPlan = (plan: PlanMseller) => ({
  cupoComprobantes: String(PLANES_MSELLER[plan].comprobantes),
  cupoRequests: String(PLANES_MSELLER[plan].requests),
  minutos: String(PLANES_MSELLER[plan].minutos),
});

const FORM_NUEVO: FormEcf = {
  rnc: '',
  razonSocial: '',
  nombreComercial: '',
  direccion: '',
  ambiente: 'TesteCF',
  plan: 'gratis',
  ...cuposDelPlan('gratis'),
  certificadoVence: '',
};

const soloDigitos = (s: string) => s.replace(/\D/g, '');

// Un requisito de la lista de "Activar". Los obligatorios son los mismos que
// comprueba ecf_cambiar_estado, en el mismo orden: si se separan, la lista dice
// "listo" y la base igual rechaza (el error de la base se sigue mostrando).
interface Requisito {
  clave: string;
  ok: boolean;
  /** false: no impide activar, pero sin él algo deja de funcionar. */
  obligatorio: boolean;
  texto: string;
  detalle?: string;
  accion?: ReactNode;
}

// Panel del super admin: alta y seguimiento de la facturación electrónica (e-CF)
// de UNA empresa. Todo lo que pasa por aquí es solo de SellAlleS; la empresa
// únicamente ve el estado en su perfil.
export function EcfConfigDialog({ companyId, companyName, open, onOpenChange }: EcfConfigDialogProps) {
  const { appUser } = useAuth();
  // Las funciones de la base comprueban is_super_admin(), que es falso mientras
  // el super admin está dentro de una empresa. Sin este aviso la ventana se vería
  // como una empresa sin configurar y guardar fallaría sin explicación. La
  // cabecera horneada cuenta igual: sigue saliendo hasta la recarga que viene
  // después de salir de la empresa.
  const dentroDeEmpresa = !!appUser?.impersonatedCompanyId || !!cabeceraImpersonacionHorneada;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Facturación electrónica — {companyName}</DialogTitle>
          <DialogDescription>
            Alta y seguimiento del e-CF con MSeller. Los cambios de estado comprueban que todo esté listo.
          </DialogDescription>
        </DialogHeader>

        {dentroDeEmpresa ? (
          <p className="py-6 text-center text-sm text-muted-foreground">
            Estás dentro de una empresa. Sal de ella para administrar la facturación electrónica.
          </p>
        ) : companyId ? (
          // Todo el estado vive en este hijo: al cerrar el diálogo se desmonta,
          // y con él la contraseña y la API key que se hayan escrito.
          <EcfConfigContenido companyId={companyId} />
        ) : null}

        <div className="flex justify-end">
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cerrar
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function EcfConfigContenido({ companyId }: { companyId: string }) {
  const { toast } = useToast();
  const { reload: recargarModulosPropios } = useModules();
  const [cargando, setCargando] = useState(true);
  const [fallo, setFallo] = useState<string | null>(null);
  // null: la empresa todavía no tiene fila en ecf_config.
  const [config, setConfig] = useState<ConfigGuardada | null>(null);
  const [formalizada, setFormalizada] = useState(true);
  const [esDemo, setEsDemo] = useState(false);
  // Como lo mira ecf_cambiar_estado: hace falta una fila con enabled; sin fila
  // está apagado (el módulo viene apagado por defecto en el catálogo).
  const [moduloEncendido, setModuloEncendido] = useState(false);
  const [encendiendoModulo, setEncendiendoModulo] = useState(false);
  const [secuencias, setSecuencias] = useState<NcfSequenceRow[]>([]);
  const [guardadas, setGuardadas] = useState<CredencialGuardada[]>([]);
  const [form, setForm] = useState<FormEcf>(FORM_NUEVO);
  // El formulario como quedó en la base, para saber si hay algo por guardar.
  const [inicial, setInicial] = useState<FormEcf>(FORM_NUEVO);
  // Si el RNC del formulario no vino de la base sino de la empresa o su sucursal, de dónde.
  const [prellenado, setPrellenado] = useState<{ rnc: string; origen: string } | null>(null);
  const [guardando, setGuardando] = useState(false);
  const [cambiandoA, setCambiandoA] = useState<EstadoEcfConfig | null>(null);

  // Lo que cambia por fuera del formulario (estado, marca de conexión, credenciales).
  // No toca el formulario: lo que se esté escribiendo no se pierde.
  const recargarEstado = useCallback(async () => {
    const [cfg, cred] = await Promise.all([
      supabase.from('ecf_config').select(COLUMNAS_CONFIG).eq('company_id', companyId).maybeSingle(),
      supabase.rpc('ecf_credenciales_guardadas', { p_company: companyId }),
    ]);
    if (!cfg.error) setConfig(cfg.data as ConfigGuardada | null);
    if (!cred.error) setGuardadas((cred.data ?? []) as CredencialGuardada[]);
  }, [companyId]);

  const leerSecuencias = useCallback(
    () =>
      supabase
        .from('ncf_sequences')
        .select(COLUMNAS_SECUENCIA)
        .eq('company_id', companyId)
        .eq('electronica', true)
        .order('created_at', { ascending: false }),
    [companyId],
  );

  const recargarSecuencias = useCallback(async () => {
    const { data, error } = await leerSecuencias();
    if (error) {
      toast({ title: 'No se pudieron leer las secuencias', description: error.message, variant: 'destructive' });
      return;
    }
    setSecuencias((data ?? []) as NcfSequenceRow[]);
  }, [leerSecuencias, toast]);

  useEffect(() => {
    let cancelado = false;
    (async () => {
      const [cfg, empresa, sucursales, cred, modulo, seqs] = await Promise.all([
        supabase.from('ecf_config').select(COLUMNAS_CONFIG).eq('company_id', companyId).maybeSingle(),
        supabase.from('companies').select('rnc, is_formalized, is_demo').eq('id', companyId).maybeSingle(),
        supabase.from('branches').select('rnc').eq('company_id', companyId).order('created_at', { ascending: true }),
        supabase.rpc('ecf_credenciales_guardadas', { p_company: companyId }),
        supabase.from('company_modules').select('enabled').eq('company_id', companyId).eq('module_key', 'ecf').maybeSingle(),
        leerSecuencias(),
      ]);
      if (cancelado) return;
      const error = cfg.error ?? empresa.error ?? sucursales.error ?? cred.error ?? modulo.error ?? seqs.error;
      if (error) {
        setFallo(error.message);
        setCargando(false);
        return;
      }

      const fila = cfg.data as (ConfigGuardada & {
        rnc_emisor: string | null; razon_social: string; nombre_comercial: string | null; direccion: string;
        plan: PlanMseller; cupo_comprobantes: number; cupo_requests: number; minutos_entre_consultas: number;
        certificado_vence: string | null;
      }) | null;

      // El RNC del emisor: el de la empresa o, si no lo tiene, el de la primera
      // sucursal que lo tenga (así está el de Vilow).
      const rncEmpresa = ((empresa.data?.rnc as string | null) ?? '').trim();
      const rncSucursal = ((sucursales.data ?? []) as { rnc: string | null }[])
        .map((s) => (s.rnc ?? '').trim())
        .find((r) => r !== '') ?? '';

      // Lo que dice la base; sin fila, un formulario vacío.
      const desdeBase: FormEcf = fila
        ? {
            rnc: formatCedulaOrRnc(fila.rnc_emisor ?? ''),
            razonSocial: fila.razon_social,
            nombreComercial: fila.nombre_comercial ?? '',
            direccion: fila.direccion,
            ambiente: fila.ambiente,
            plan: fila.plan,
            cupoComprobantes: String(fila.cupo_comprobantes),
            cupoRequests: String(fila.cupo_requests),
            minutos: String(fila.minutos_entre_consultas),
            certificadoVence: fila.certificado_vence ?? '',
          }
        : FORM_NUEVO;
      const rncPrellenado = desdeBase.rnc
        ? null
        : rncEmpresa
          ? { rnc: formatCedulaOrRnc(rncEmpresa), origen: 'la empresa' }
          : rncSucursal
            ? { rnc: formatCedulaOrRnc(rncSucursal), origen: 'su sucursal' }
            : null;
      setPrellenado(rncPrellenado);

      setConfig(fila ? { estado: fila.estado, ambiente: fila.ambiente, conexion_probada_at: fila.conexion_probada_at, activada_at: fila.activada_at } : null);
      setFormalizada(!!empresa.data?.is_formalized);
      setEsDemo(!!empresa.data?.is_demo);
      setModuloEncendido(modulo.data?.enabled === true);
      setSecuencias((seqs.data ?? []) as NcfSequenceRow[]);
      setGuardadas((cred.data ?? []) as CredencialGuardada[]);
      setForm(rncPrellenado ? { ...desdeBase, rnc: rncPrellenado.rnc } : desdeBase);
      setInicial(desdeBase);
      setCargando(false);
    })();
    return () => { cancelado = true; };
  }, [companyId, leerSecuencias]);

  // El mismo upsert del diálogo de módulos. Solo enciende: para apagarlo está
  // ese diálogo (apagarlo con la empresa activa deja de emitir e-CF).
  const encenderModulo = async () => {
    setEncendiendoModulo(true);
    const { error } = await supabase
      .from('company_modules')
      .upsert({ company_id: companyId, module_key: 'ecf', enabled: true }, { onConflict: 'company_id,module_key' });
    setEncendiendoModulo(false);
    if (error) {
      toast({ title: 'No se pudo encender el módulo', description: error.message, variant: 'destructive' });
      return;
    }
    setModuloEncendido(true);
    toast({ title: 'Módulo de facturación electrónica encendido' });
    // Si la empresa es la del propio super admin, que su menú lo vea.
    recargarModulosPropios();
  };

  const cambiar = (patch: Partial<FormEcf>) => setForm((f) => ({ ...f, ...patch }));

  const elegirPlan = (plan: PlanMseller) => cambiar({ plan, ...cuposDelPlan(plan) });

  const hayCambios = (Object.keys(form) as (keyof FormEcf)[]).some((k) => form[k] !== inicial[k]);

  const guardar = async () => {
    const rnc = soloDigitos(form.rnc);
    if (!/^\d{9}(\d{2})?$/.test(rnc)) {
      toast({ title: 'RNC no válido', description: 'Debe tener 9 dígitos (RNC) u 11 (cédula).', variant: 'destructive' });
      return;
    }
    if (!form.razonSocial.trim()) {
      toast({ title: 'Falta la razón social', description: 'Es el nombre con que la empresa figura ante la DGII.', variant: 'destructive' });
      return;
    }
    if (!form.direccion.trim()) {
      toast({ title: 'Falta la dirección', description: 'Aparece en el comprobante como dirección del emisor.', variant: 'destructive' });
      return;
    }
    const cupos = [form.cupoComprobantes, form.cupoRequests, form.minutos].map(Number);
    if (cupos.some((n) => !Number.isInteger(n) || n <= 0)) {
      toast({ title: 'Cupo no válido', description: 'Los cupos y los minutos entre consultas son números enteros mayores que cero.', variant: 'destructive' });
      return;
    }

    setGuardando(true);
    // Sin estado, conexion_probada_at ni activada_at: la base no deja escribirlos
    // desde aquí (solo estas columnas). Por eso no es un upsert: el upsert de
    // PostgREST también reescribe company_id, y esa columna solo se escribe al crear.
    const datos = {
      rnc_emisor: rnc,
      razon_social: form.razonSocial.trim(),
      nombre_comercial: form.nombreComercial.trim() || null,
      direccion: form.direccion.trim(),
      ambiente: form.ambiente,
      plan: form.plan,
      cupo_comprobantes: cupos[0],
      cupo_requests: cupos[1],
      minutos_entre_consultas: cupos[2],
      certificado_vence: form.certificadoVence || null,
    };
    let error: { message: string } | null;
    if (config) {
      const r = await supabase.from('ecf_config').update(datos).eq('company_id', companyId).select('company_id');
      error = r.error ?? (r.data && r.data.length === 0
        ? { message: 'La configuración ya no existe. Cierra y vuelve a abrir la ventana.' }
        : null);
    } else {
      ({ error } = await supabase.from('ecf_config').insert({ company_id: companyId, ...datos }));
    }
    setGuardando(false);
    if (error) {
      toast({ title: 'No se pudo guardar', description: error.message, variant: 'destructive' });
      return;
    }
    setInicial(form);
    toast({ title: 'Datos guardados' });
    // Cambiar el ambiente borra la marca de conexión probada (la base lo hace).
    await recargarEstado();
  };

  const cambiarEstado = async (estado: EstadoEcfConfig) => {
    setCambiandoA(estado);
    const { error } = await supabase.rpc('ecf_cambiar_estado', { p_company: companyId, p_estado: estado });
    setCambiandoA(null);
    if (error) {
      // La base dice qué falta, en español (formalizada, módulo, datos, conexión, secuencia E32…).
      toast({ title: 'No se pudo cambiar el estado', description: error.message, variant: 'destructive' });
      return;
    }
    toast({ title: `Estado: ${ECF_ESTADO_CONFIG_NOMBRE[estado]}` });
    await recargarEstado();
  };

  if (cargando) {
    return (
      <div className="flex justify-center py-10">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }
  if (fallo) {
    return (
      <p className="py-6 text-center text-sm text-destructive">
        No se pudo cargar la configuración: {fallo}
      </p>
    );
  }

  const hoy = new Date().toLocaleDateString('en-CA');
  const dias = diasParaVencer(form.certificadoVence, hoy);
  // Con la empresa activa la base no deja cambiar el ambiente (los comprobantes
  // siguientes saldrían por otro sin pasar las comprobaciones de activar).
  const ambienteBloqueado = config?.estado === 'activa';

  // Lo guardado, no lo que se está escribiendo: la base mira la fila.
  const emisorGuardado =
    !!config && soloDigitos(inicial.rnc) !== '' && inicial.razonSocial.trim() !== '' && inicial.direccion.trim() !== '';
  const requisitos: Requisito[] = [
    {
      clave: 'formalizada',
      ok: formalizada,
      obligatorio: true,
      texto: 'Empresa formalizada',
      detalle: formalizada ? undefined : 'Se marca en el perfil de la empresa, en Facturación fiscal.',
    },
    {
      clave: 'modulo',
      ok: moduloEncendido,
      obligatorio: true,
      texto: 'Módulo de facturación electrónica encendido',
      detalle: !moduloEncendido && !formalizada ? 'Se puede encender cuando la empresa esté formalizada.' : undefined,
      accion: moduloEncendido ? undefined : (
        <Button size="sm" variant="outline" onClick={encenderModulo} disabled={!formalizada || encendiendoModulo}>
          {encendiendoModulo && <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />}
          Encender
        </Button>
      ),
    },
    {
      clave: 'emisor',
      ok: emisorGuardado,
      obligatorio: true,
      texto: 'Datos del emisor guardados (RNC, razón social y dirección)',
      detalle: emisorGuardado ? undefined : 'Llénalos arriba y usa "Guardar datos".',
    },
    {
      clave: 'conexion',
      ok: !!config?.conexion_probada_at,
      obligatorio: true,
      texto: config
        ? `Conexión con MSeller probada en ${etiquetaAmbiente(config.ambiente)}`
        : 'Conexión con MSeller probada en el ambiente en uso',
      detalle: config?.conexion_probada_at
        ? finDeOracion(`El ${fechaHora(config.conexion_probada_at)}`)
        : 'Guarda las credenciales de ese ambiente y usa "Probar conexión".',
    },
    {
      clave: 'e32',
      ok: hayEVigente(secuencias, 'consumer', hoy),
      obligatorio: true,
      texto: 'Secuencia E32 vigente (consumo)',
      detalle: hayEVigente(secuencias, 'consumer', hoy) ? undefined : 'Cárgala en "Secuencias e-NCF".',
    },
    {
      clave: 'ambiente',
      ok: !!config && (config.ambiente === 'eCF' || esDemo),
      obligatorio: true,
      texto: config ? `Ambiente permitido: ${etiquetaAmbiente(config.ambiente)}` : 'Ambiente permitido',
      detalle: !config
        ? 'Guarda los datos primero.'
        : config.ambiente === 'eCF' || esDemo
          ? undefined
          : 'Solo la empresa demo se activa en Pruebas o Certificación, para que las ventas reales nunca vayan a la DGII de prueba. Esta empresa se activa en Producción (eCF).',
    },
    {
      clave: 'e31',
      ok: hayEVigente(secuencias, 'fiscal', hoy),
      obligatorio: false,
      texto: 'Secuencia E31 vigente (crédito fiscal)',
      detalle: hayEVigente(secuencias, 'fiscal', hoy) ? undefined : 'Sin ella no se puede vender con crédito fiscal a un cliente con RNC.',
    },
    {
      clave: 'e34',
      ok: hayEVigente(secuencias, 'nota_credito', hoy),
      obligatorio: false,
      texto: 'Secuencia E34 vigente (nota de crédito)',
      detalle: hayEVigente(secuencias, 'nota_credito', hoy) ? undefined : 'Hace falta para anular ventas que ya tienen e-CF.',
    },
  ];
  const listoParaActivar = requisitos.every((r) => r.ok || !r.obligatorio);

  return (
    <div className="space-y-4">
      {/* Emisor */}
      <section className="space-y-3 rounded-lg border p-4">
        <h3 className="text-sm font-semibold">Emisor</h3>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="ecf-rnc">RNC o cédula</Label>
            <Input
              id="ecf-rnc"
              value={form.rnc}
              onChange={(e) => cambiar({ rnc: formatCedulaOrRnc(e.target.value) })}
              placeholder="000-00000-0"
              inputMode="numeric"
            />
            {prellenado && form.rnc === prellenado.rnc && (
              <p className="text-xs text-muted-foreground">Tomado de {prellenado.origen}: confírmalo.</p>
            )}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="ecf-razon">Razón social</Label>
            <Input id="ecf-razon" value={form.razonSocial} onChange={(e) => cambiar({ razonSocial: e.target.value })} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="ecf-comercial">Nombre comercial (opcional)</Label>
            <Input id="ecf-comercial" value={form.nombreComercial} onChange={(e) => cambiar({ nombreComercial: e.target.value })} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="ecf-direccion">Dirección</Label>
            <Input id="ecf-direccion" value={form.direccion} onChange={(e) => cambiar({ direccion: e.target.value })} />
          </div>
        </div>
      </section>

      {/* Ambiente y plan */}
      <section className="space-y-3 rounded-lg border p-4">
        <h3 className="text-sm font-semibold">Ambiente y plan</h3>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label>Ambiente</Label>
            <Select
              value={form.ambiente}
              onValueChange={(v) => cambiar({ ambiente: v as AmbienteEcf })}
              disabled={ambienteBloqueado}
            >
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {ECF_AMBIENTES.map((a) => (
                  <SelectItem key={a} value={a}>{etiquetaAmbiente(a)}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            {ambienteBloqueado && (
              <p className="text-xs text-muted-foreground">
                Para cambiar el ambiente, pasa primero la empresa a preparación.
              </p>
            )}
          </div>
          <div className="space-y-1.5">
            <Label>Plan de MSeller</Label>
            <Select value={form.plan} onValueChange={(v) => elegirPlan(v as PlanMseller)}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {PLANES.map((p) => (
                  <SelectItem key={p} value={p}>
                    {PLANES_MSELLER[p].nombre} — {numero(PLANES_MSELLER[p].comprobantes)} comprobantes
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="space-y-1.5">
            <Label htmlFor="ecf-cupo-comp">Comprobantes al mes</Label>
            <Input id="ecf-cupo-comp" type="number" min={1} value={form.cupoComprobantes} onChange={(e) => cambiar({ cupoComprobantes: e.target.value })} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="ecf-cupo-req">Requests al mes</Label>
            <Input id="ecf-cupo-req" type="number" min={1} value={form.cupoRequests} onChange={(e) => cambiar({ cupoRequests: e.target.value })} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="ecf-minutos">Minutos entre consultas</Label>
            <Input id="ecf-minutos" type="number" min={1} value={form.minutos} onChange={(e) => cambiar({ minutos: e.target.value })} />
          </div>
        </div>
        <p className="text-xs text-muted-foreground">
          Al elegir el plan se rellenan los tres valores; se pueden ajustar si el acuerdo con MSeller es otro.
          El plan es por RNC emisor: esta empresa tiene su propio cupo.
        </p>
      </section>

      {/* Certificado */}
      <section className="space-y-3 rounded-lg border p-4">
        <h3 className="text-sm font-semibold">Vencimiento del certificado</h3>
        <div className="space-y-1.5 sm:max-w-xs">
          <Label htmlFor="ecf-certificado">Fecha en que vence el certificado digital</Label>
          <Input id="ecf-certificado" type="date" value={form.certificadoVence} onChange={(e) => cambiar({ certificadoVence: e.target.value })} />
          {dias !== null && (
            <p className={cn('text-xs', certificadoPorVencer(form.certificadoVence, hoy) ? 'font-medium text-destructive' : 'text-muted-foreground')}>
              {dias < 0
                ? `Venció el ${fechaDMA(form.certificadoVence)}`
                : dias === 0
                  ? 'Vence hoy'
                  : `Faltan ${dias} día${dias === 1 ? '' : 's'}`}
            </p>
          )}
        </div>
      </section>

      <div className="flex items-center justify-end gap-3">
        {config && hayCambios && <span className="text-xs text-muted-foreground">Hay cambios sin guardar.</span>}
        <Button onClick={guardar} disabled={guardando || (!!config && !hayCambios)}>
          {guardando && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          Guardar datos
        </Button>
      </div>

      {/* Credenciales */}
      <CredencialesEcf
        companyId={companyId}
        ambienteInicial={config?.ambiente ?? form.ambiente}
        ambienteEnUso={config?.ambiente ?? null}
        guardadas={guardadas}
        onCambio={recargarEstado}
      />

      {/* Postulación: el cliente no ve estos datos, se los da SellAlleS */}
      <section className="space-y-2 rounded-lg border p-4">
        <h3 className="text-sm font-semibold">Datos para la postulación en la DGII</h3>
        <p className="text-xs text-muted-foreground">
          Dáselos a la empresa cuando se postule en la Oficina Virtual.
        </p>
        <ul className="list-disc space-y-0.5 pl-5 text-sm">
          <li>Software externo: &quot;MSeller&quot;, versión 1.0.</li>
          <li>
            URL de recepción y de aprobación comercial:{' '}
            <code className="rounded bg-muted px-1 py-0.5 text-xs break-all">https://ecf.api.mseller.app/CerteCF</code>
            {' '}(en producción, <code className="rounded bg-muted px-1 py-0.5 text-xs break-all">https://ecf.api.mseller.app/eCF</code>).
          </li>
          <li>URL de autenticación: en blanco.</li>
        </ul>
      </section>

      {/* Secuencias e-NCF */}
      <EcfSecuenciasSection
        companyId={companyId}
        ambiente={config?.ambiente ?? null}
        secuencias={secuencias}
        hoy={hoy}
        onCambio={recargarSecuencias}
      />

      {/* Requisitos y estado */}
      <section className="space-y-3 rounded-lg border p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">Requisitos y estado</h3>
          {config && <Badge variant={ESTADO_VARIANT[config.estado]}>{ECF_ESTADO_CONFIG_NOMBRE[config.estado]}</Badge>}
        </div>

        <ul className="space-y-2">
          {requisitos.map((r) => (
            <li key={r.clave} className="flex items-start justify-between gap-3">
              <div className="flex min-w-0 items-start gap-2">
                {r.ok ? (
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" aria-label="Listo" />
                ) : r.obligatorio ? (
                  <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" aria-label="Falta" />
                ) : (
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" aria-label="Recomendado" />
                )}
                <div className="min-w-0">
                  <p className="text-sm">
                    {r.texto}
                    {!r.obligatorio && <span className="text-xs text-muted-foreground"> · recomendado</span>}
                  </p>
                  {r.detalle && <p className="text-xs text-muted-foreground">{r.detalle}</p>}
                </div>
              </div>
              {r.accion && <div className="shrink-0">{r.accion}</div>}
            </li>
          ))}
        </ul>

        {config && (
          <>
            {config.activada_at && (
              <p className="text-xs text-muted-foreground">
                {finDeOracion(`Activada por última vez el ${fechaHora(config.activada_at)}`)}
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              {ESTADOS.map(({ valor, boton }) => (
                <Button
                  key={valor}
                  size="sm"
                  variant={config.estado === valor ? 'default' : 'outline'}
                  disabled={
                    config.estado === valor || cambiandoA !== null || hayCambios
                    || (valor === 'activa' && !listoParaActivar)
                  }
                  onClick={() => cambiarEstado(valor)}
                >
                  {cambiandoA === valor && <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />}
                  {boton}
                </Button>
              ))}
            </div>
            {hayCambios ? (
              <p className="text-xs text-muted-foreground">Guarda los cambios antes de cambiar el estado.</p>
            ) : config.estado !== 'activa' && !listoParaActivar ? (
              <p className="text-xs text-muted-foreground">
                &quot;Activa&quot; se habilita cuando todo lo obligatorio esté listo.
              </p>
            ) : null}
          </>
        )}
      </section>
    </div>
  );
}

interface CredencialesEcfProps {
  companyId: string;
  ambienteInicial: AmbienteEcf;
  /** El ambiente guardado de la empresa; null si aún no tiene fila. */
  ambienteEnUso: AmbienteEcf | null;
  guardadas: CredencialGuardada[];
  /** Algo cambió en la base (credenciales o marca de conexión): que el diálogo lo vuelva a leer. */
  onCambio: () => void | Promise<void>;
}

// La contraseña y la API key viven solo en el estado de este componente: nunca
// se rellenan con lo guardado (el servidor no las devuelve), se borran en cuanto
// se guardan y desaparecen con el diálogo. No se registran en ningún sitio.
function CredencialesEcf({ companyId, ambienteInicial, ambienteEnUso, guardadas, onCambio }: CredencialesEcfProps) {
  const { toast } = useToast();
  const [ambiente, setAmbiente] = useState<AmbienteEcf>(ambienteInicial);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [trabajando, setTrabajando] = useState<'guardar' | 'probar' | null>(null);

  const guardada = guardadas.find((g) => g.ambiente === ambiente);

  const limpiar = () => {
    setEmail('');
    setPassword('');
    setApiKey('');
  };

  // Lo escrito es de un ambiente: al cambiarlo se borra, para no guardar las
  // credenciales de pruebas como las de producción.
  const elegirAmbiente = (a: AmbienteEcf) => {
    setAmbiente(a);
    limpiar();
  };

  const guardarCredenciales = async () => {
    if (!email.trim() || !password || !apiKey.trim()) {
      toast({
        title: 'Faltan datos',
        description: 'Escribe el correo, la contraseña y la API key de la cuenta de MSeller.',
        variant: 'destructive',
      });
      return;
    }
    setTrabajando('guardar');
    const r = await administrarEcf({
      accion: 'guardar_credenciales',
      companyId,
      ambiente,
      email: email.trim(),
      password,
      apiKey: apiKey.trim(),
    });
    setTrabajando(null);
    if (!r.ok) {
      toast({ title: 'No se pudieron guardar las credenciales', description: r.error, variant: 'destructive' });
      return;
    }
    limpiar();
    toast({ title: 'Credenciales guardadas', description: 'Prueba la conexión para dejar la empresa lista.' });
    // Guardar otras credenciales del ambiente en uso borra la marca de conexión probada.
    await onCambio();
  };

  const probarConexion = async () => {
    setTrabajando('probar');
    const r = await administrarEcf({ accion: 'probar_conexion', companyId, ambiente });
    setTrabajando(null);
    if (!r.ok) {
      toast({ title: 'La conexión falló', description: r.error, variant: 'destructive' });
    } else if (r.marcada) {
      toast({ title: 'Conexión exitosa', description: 'MSeller aceptó la cuenta y la API key. Quedó marcada como probada.' });
    } else {
      // Funcionó, pero falta algo para que cuente: se dice qué, sin que parezca un error.
      const aviso = avisoPruebaSinMarca(ambiente, ambienteEnUso);
      toast({ title: aviso.titulo, description: aviso.descripcion });
    }
    await onCambio();
  };

  return (
    <section className="space-y-3 rounded-lg border p-4">
      <h3 className="text-sm font-semibold">Credenciales por ambiente</h3>

      <div className="space-y-1.5 sm:max-w-xs">
        <Label>Ambiente de las credenciales</Label>
        <Select value={ambiente} onValueChange={(v) => elegirAmbiente(v as AmbienteEcf)} disabled={trabajando !== null}>
          <SelectTrigger><SelectValue /></SelectTrigger>
          <SelectContent>
            {ECF_AMBIENTES.map((a) => (
              <SelectItem key={a} value={a}>
                {etiquetaAmbiente(a)}{guardadas.some((g) => g.ambiente === a) ? ' — guardadas' : ''}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {ambienteEnUso && (
          <p className="text-xs text-muted-foreground">
            {ambiente === ambienteEnUso
              ? 'Es el ambiente en uso de la empresa.'
              : 'No es el ambiente en uso de la empresa: probarlo no cuenta para activarla.'}
          </p>
        )}
      </div>

      <p className="text-xs text-muted-foreground">
        {guardada
          // updated_at también se mueve cada vez que se renueva la sesión con MSeller:
          // dice cuándo hubo actividad, no cuándo se escribieron las credenciales.
          ? finDeOracion(`Cuenta guardada: ${guardada.email}. Última actividad: ${fechaHora(guardada.updated_at)}`)
          : 'Todavía no hay credenciales guardadas en este ambiente.'}
        {' '}Por seguridad, la contraseña y la API key no se muestran nunca: para cambiarlas, escribe las nuevas.
      </p>

      <div className="grid gap-3 sm:grid-cols-3">
        <div className="space-y-1.5">
          <Label htmlFor="ecf-cred-email">Correo de la cuenta</Label>
          <Input
            id="ecf-cred-email"
            type="email"
            autoComplete="off"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="ecf-cred-password">Contraseña</Label>
          <PasswordInput
            id="ecf-cred-password"
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="ecf-cred-apikey">API key</Label>
          <PasswordInput
            id="ecf-cred-apikey"
            autoComplete="off"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
          />
        </div>
      </div>

      <div className="flex flex-wrap justify-end gap-2">
        <Button
          variant="outline"
          onClick={probarConexion}
          disabled={trabajando !== null || !guardada}
          title={
            guardada
              ? 'Inicia sesión con las credenciales guardadas y prueba la API key con una consulta (gasta 1 del cupo de consultas).'
              : 'Primero guarda las credenciales de este ambiente.'
          }
        >
          {trabajando === 'probar' && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          Probar conexión
        </Button>
        <Button onClick={guardarCredenciales} disabled={trabajando !== null}>
          {trabajando === 'guardar' && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          Guardar credenciales
        </Button>
      </div>
    </section>
  );
}
