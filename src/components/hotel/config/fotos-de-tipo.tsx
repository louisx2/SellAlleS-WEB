'use client';

import { useRef, useState, type ChangeEvent, type Dispatch, type SetStateAction } from 'react';
import { ImagePlus, Loader2 } from 'lucide-react';
import { ProductImage } from '@/components/products/product-image';
import { Button } from '@/components/ui/button';
import { MAX_FOTOS_DE_TIPO } from '@/lib/hotel-enlace';
import { subirFotoDeTipo } from '@/lib/hotel-api';
import { CLASE_ERROR } from '../campos';

const TOPE = `Son hasta ${MAX_FOTOS_DE_TIPO} fotos.`;

/** Las fotos de un tipo de habitación, dentro de su diálogo. Aquí se suben; la lista la guarda el
 *  diálogo con lo demás. Quitar una no la borra del almacén: otra pantalla puede estar usándola. */
export function FotosDeTipo({ companyId, fotos, onChange, onSubiendo, disabled }: {
  companyId: string | undefined;
  fotos: string[];
  onChange: Dispatch<SetStateAction<string[]>>;
  onSubiendo: (subiendo: boolean) => void;
  disabled: boolean;
}) {
  const archivo = useRef<HTMLInputElement>(null);
  /** Cuál va, mientras se suben. */
  const [subiendo, setSubiendo] = useState<{ va: number; de: number } | null>(null);
  const [aviso, setAviso] = useState('');
  const llena = fotos.length >= MAX_FOTOS_DE_TIPO;

  const agregar = async (e: ChangeEvent<HTMLInputElement>) => {
    const escogidas = Array.from(e.target.files ?? []);
    e.target.value = ''; // para poder escoger la misma otra vez
    if (subiendo || escogidas.length === 0) return;
    if (!companyId) { setAviso('No se pudo determinar la empresa.'); return; }
    const caben = escogidas.slice(0, MAX_FOTOS_DE_TIPO - fotos.length);
    const avisos = caben.length < escogidas.length ? [`${TOPE} Se dejaron fuera ${escogidas.length - caben.length}.`] : [];
    setAviso(avisos.join(' '));
    onSubiendo(true);
    for (const [i, file] of caben.entries()) {
      setSubiendo({ va: i + 1, de: caben.length });
      const r = await subirFotoDeTipo(companyId, file);
      if (r.ok) { onChange((antes) => [...antes, r.data]); continue; }
      // Sin conexión, las que faltan tampoco van a subir: se dice una vez, por todas.
      const faltan = caben.length - i;
      avisos.push(r.sinRespuesta
        ? `No hay conexión: ${faltan === 1 ? 'quedó 1 foto' : `quedaron ${faltan} fotos`} sin subir. Revisa el internet e inténtalo de nuevo.`
        : `No se pudo subir «${file.name}». ${r.error}`);
      setAviso(avisos.join(' '));
      if (r.sinRespuesta) break;
    }
    setSubiendo(null); onSubiendo(false);
  };

  const quitar = (url: string) => { onChange((antes) => antes.filter((f) => f !== url)); setAviso(''); };
  const primera = (url: string) => onChange((antes) => [url, ...antes.filter((f) => f !== url)]);
  const quieta = disabled || !!subiendo;

  return (
    <div className="space-y-2" role="group" aria-labelledby="htp-fotos">
      <p id="htp-fotos" className="text-sm font-medium">Fotos (opcional)</p>
      <p className="text-xs text-muted-foreground">La primera es la portada en el enlace de reservas.</p>
      {fotos.length > 0 && (
        <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {fotos.map((url, i) => (
            <li key={url} className="min-w-0 space-y-1 rounded-md border p-1">
              <ProductImage image={url} alt={`Foto ${i + 1}`} variant="thumb" className="aspect-square w-full rounded" />
              {i === 0 ? (
                <p className="flex h-8 items-center justify-center text-xs font-medium">Portada</p>
              ) : (
                <Button type="button" variant="ghost" size="sm" className="h-8 w-full px-1 text-xs" disabled={quieta}
                  onClick={() => primera(url)} aria-label={`Poner primera la foto ${i + 1}`}>
                  Poner primera
                </Button>
              )}
              <Button type="button" variant="outline" size="sm" className="h-8 w-full px-1 text-xs" disabled={quieta}
                onClick={() => quitar(url)} aria-label={`Quitar la foto ${i + 1}`}>
                Quitar
              </Button>
            </li>
          ))}
        </ul>
      )}
      <input ref={archivo} type="file" accept="image/*" multiple className="hidden" onChange={agregar} />
      <Button type="button" variant="secondary" size="sm" disabled={quieta || llena} onClick={() => archivo.current?.click()}>
        {subiendo ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <ImagePlus className="mr-2 h-4 w-4" />}
        {subiendo ? (subiendo.de > 1 ? `Subiendo foto ${subiendo.va} de ${subiendo.de}…` : 'Subiendo foto…') : llena ? TOPE : 'Agregar fotos'}
      </Button>
      {aviso && <p role="alert" className={CLASE_ERROR}>{aviso}</p>}
    </div>
  );
}
