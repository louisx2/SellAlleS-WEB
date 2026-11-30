'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Store, Loader2, Eye, EyeOff, AlertTriangle } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { supabase } from '@/lib/supabase/client';

// La sesión de recuperación vive SOLO en la memoria de esta pestaña, en un
// cliente aparte. Antes se abría en el cliente de la app: quedaba en
// localStorage y supabase-js la avisaba por BroadcastChannel a todas las
// pestañas abiertas. La pestaña donde el usuario pidió el enlace (casi siempre
// sigue en /login) la veía fuera de /reset-password y la cerraba en el servidor
// a los pocos milisegundos; al guardar la contraseña ya no había sesión y la
// página decía que el enlace había expirado. Sin persistencia no hay
// localStorage ni BroadcastChannel: ninguna otra pestaña se entera, y la sesión
// no puede servir para entrar a la app.
let clienteRecuperacion: SupabaseClient | null = null;
function recuperacion(): SupabaseClient {
  clienteRecuperacion ??= createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL ?? '',
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? '',
    {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
        storageKey: 'sellalles-recuperacion',
      },
    },
  );
  return clienteRecuperacion;
}

// Misma política que el registro (login/page.tsx).
function validatePassword(pw: string): string | null {
  if (pw.length < 8) return 'La contraseña debe tener al menos 8 caracteres.';
  if (!/[A-Z]/.test(pw)) return 'Debe incluir al menos una letra mayúscula.';
  if (!/[a-z]/.test(pw)) return 'Debe incluir al menos una letra minúscula.';
  if (!/\d/.test(pw)) return 'Debe incluir al menos un número.';
  if (!/[@$!%*?&._\-\/#]/.test(pw)) return 'Debe incluir al menos un carácter especial (@, $, !, %, *, ?, &, ., _, -, /, #).';
  return null;
}

type Status = 'verifying' | 'ready' | 'invalid';

export default function ResetPasswordPage() {
  const router = useRouter();
  const { toast } = useToast();
  const [status, setStatus] = useState<Status>('verifying');
  const [invalidReason, setInvalidReason] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);

  // El hash del enlace de recuperación (#access_token...&type=recovery) lo
  // captura un script inline en el layout raíz ANTES de que cargue cualquier
  // bundle (sessionStorage 'pwRecoveryHash'), y el cliente de la app tampoco lo
  // procesa en esta ruta (lib/supabase/client.ts). Aquí la página establece la
  // sesión ELLA MISMA, en su cliente en memoria: si los tokens son forjados o
  // vencidos, el servidor los rechaza → inválido. NUNCA se confía en una sesión
  // ya abierta (getSession) — eso permitiría cambiar la clave de un navegador
  // logueado sin conocer la contraseña anterior.
  useEffect(() => {
    let cancelled = false;
    const markInvalid = (reason: string) => {
      if (!cancelled) { setInvalidReason(reason); setStatus('invalid'); }
    };

    (async () => {
      // Se conserva en sessionStorage (solo esta pestaña) hasta que la
      // contraseña quede cambiada: como la sesión no se persiste, un refresh
      // (o el doble-mount de StrictMode en dev) la vuelve a validar con esto.
      const rawHash = sessionStorage.getItem('pwRecoveryHash');

      if (!rawHash) {
        markInvalid('Abre esta página desde el enlace de recuperación que te enviamos por correo. Si ya lo usaste, solicita uno nuevo desde "¿Olvidaste tu contraseña?".');
        return;
      }

      const params = new URLSearchParams(rawHash);

      // Supabase redirige con el error en el hash cuando el enlace ya se usó o venció.
      const errCode = params.get('error_code');
      if (errCode || params.get('error')) {
        markInvalid(errCode === 'otp_expired'
          ? 'Este enlace ya fue usado o expiró. Solicita uno nuevo desde "¿Olvidaste tu contraseña?".'
          : (params.get('error_description') || 'El enlace de recuperación es inválido. Solicita uno nuevo.'));
        return;
      }

      const access_token = params.get('access_token');
      const refresh_token = params.get('refresh_token');
      if (!access_token || !refresh_token) {
        markInvalid('El enlace llegó incompleto. Solicita uno nuevo desde "¿Olvidaste tu contraseña?".');
        return;
      }

      const { data, error } = await recuperacion().auth.setSession({ access_token, refresh_token });
      if (error || !data.session) {
        markInvalid('El enlace de recuperación es inválido o ya expiró. Solicita uno nuevo desde "¿Olvidaste tu contraseña?".');
        return;
      }
      if (!cancelled) setStatus('ready');
    })();

    return () => { cancelled = true; };
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const policyError = validatePassword(password);
    if (policyError) {
      toast({ title: 'Contraseña insegura', description: policyError, variant: 'destructive' });
      return;
    }
    if (password !== confirmPassword) {
      toast({ title: 'Las contraseñas no coinciden', variant: 'destructive' });
      return;
    }

    setIsSaving(true);
    try {
      const cliente = recuperacion();
      const { data, error } = await cliente.auth.updateUser({ password });
      if (error) throw error;

      // Cerrar la sesión de recuperación y, con ella, las demás sesiones de la
      // cuenta (alcance global): tras cambiar la contraseña, todos los
      // dispositivos entran de nuevo con la nueva.
      await cliente.auth.signOut();
      sessionStorage.removeItem('pwRecoveryHash');
      // Si este navegador tenía abierta la sesión normal de ESA misma cuenta,
      // el cierre global ya la revocó en el servidor: soltarla también aquí
      // para que /login no rebote al panel con una sesión muerta.
      const { data: actual } = await supabase.auth.getSession();
      if (data.user && actual.session?.user.id === data.user.id) {
        await supabase.auth.signOut({ scope: 'local' });
      }
      toast({ title: 'Contraseña actualizada', description: 'Ya puedes iniciar sesión con tu nueva contraseña.' });
      router.replace('/login');
    } catch (err: any) {
      const raw = err?.message ?? '';
      const msg = /different from the old|should be different/i.test(raw)
        ? 'La nueva contraseña debe ser distinta a la anterior.'
        : /session|not authenticated|Auth session missing/i.test(raw)
          ? 'La sesión de recuperación expiró. Solicita un nuevo enlace.'
          : (raw || 'No se pudo actualizar la contraseña.');
      toast({ title: 'Error al actualizar', description: msg, variant: 'destructive' });
      setIsSaving(false);
    }
  };

  return (
    <div className="relative flex min-h-screen items-center justify-center bg-background p-4">
      <Card className="w-full max-w-sm">
        <CardHeader className="text-center">
          <a
            href={process.env.NEXT_PUBLIC_LANDING_URL || 'https://sellalles.com'}
            className="flex justify-center items-center mb-4 hover:opacity-80 transition-opacity"
          >
            <Store className="h-8 w-8 text-primary" />
            <span className="ml-2 font-bold text-2xl">SellAlleS</span>
          </a>
          <CardTitle>Nueva Contraseña</CardTitle>
          <CardDescription>
            {status === 'invalid'
              ? 'No pudimos validar tu enlace de recuperación.'
              : 'Ingresa tu nueva contraseña para acceder a tu cuenta.'}
          </CardDescription>
        </CardHeader>

        {status === 'verifying' && (
          <CardContent className="flex flex-col items-center gap-3 py-8">
            <Loader2 className="h-8 w-8 animate-spin text-primary" />
            <p className="text-sm text-muted-foreground">Verificando enlace…</p>
          </CardContent>
        )}

        {status === 'invalid' && (
          <>
            <CardContent className="flex flex-col items-center gap-3 py-6 text-center">
              <AlertTriangle className="h-8 w-8 text-destructive" />
              <p className="text-sm text-muted-foreground">{invalidReason}</p>
            </CardContent>
            <CardFooter>
              <Button asChild className="w-full">
                <Link href="/login">Volver a Iniciar Sesión</Link>
              </Button>
            </CardFooter>
          </>
        )}

        {status === 'ready' && (
          <form onSubmit={handleSubmit}>
            <CardContent className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="password">Nueva Contraseña</Label>
                <div className="relative">
                  <Input id="password" type={showPassword ? 'text' : 'password'} value={password}
                    onChange={(e) => setPassword(e.target.value)} required disabled={isSaving}
                    placeholder="Mínimo 8 caracteres" />
                  <Button type="button" variant="ghost" size="icon"
                    className="absolute right-0 top-0 h-full px-3 py-2 hover:bg-transparent"
                    onClick={() => setShowPassword(!showPassword)}>
                    {showPassword ? <EyeOff className="h-4 w-4 text-muted-foreground" /> : <Eye className="h-4 w-4 text-muted-foreground" />}
                  </Button>
                </div>
              </div>
              <div className="space-y-2">
                <Label htmlFor="confirm-password">Confirmar Contraseña</Label>
                <div className="relative">
                  <Input id="confirm-password" type={showConfirmPassword ? 'text' : 'password'} value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)} required disabled={isSaving} />
                  <Button type="button" variant="ghost" size="icon"
                    className="absolute right-0 top-0 h-full px-3 py-2 hover:bg-transparent"
                    onClick={() => setShowConfirmPassword(!showConfirmPassword)}>
                    {showConfirmPassword ? <EyeOff className="h-4 w-4 text-muted-foreground" /> : <Eye className="h-4 w-4 text-muted-foreground" />}
                  </Button>
                </div>
              </div>
              <p className="text-xs text-muted-foreground">
                Usa al menos 8 caracteres, con mayúscula, minúscula, número y un carácter especial.
              </p>
            </CardContent>
            <CardFooter>
              <Button type="submit" className="w-full" disabled={isSaving}>
                {isSaving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                Actualizar Contraseña
              </Button>
            </CardFooter>
          </form>
        )}
      </Card>
    </div>
  );
}
