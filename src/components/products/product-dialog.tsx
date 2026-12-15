'use client';

import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
  DialogTrigger,
  DialogClose,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import { Switch } from '@/components/ui/switch';
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import type { Product } from '@/lib/types';
import {
  UNITS, DEFAULT_UNIT_CODE, getUnit, unitAllowsDecimals, normalizeQty,
  normalizeUnitCode, parseQtyInput, formatQty, formatQuantity, type UnitCode,
} from '@/lib/units';
import { findInOtherBranches, transferLink, type ExistingElsewhere } from '@/lib/transfers';
import { useToast } from '@/hooks/use-toast';
import { useProducts } from '@/context/product-provider';
import { useSuppliers } from '@/context/supplier-provider';
import { useCategories } from '@/context/category-provider';
import { useLocations } from '@/context/location-provider';
import { useAuth } from '@/context/auth-provider';
import { useBranches } from '@/context/branch-provider';
import { factorItbis, formatoPorcentaje, gananciaDelPrecio, precioConGanancia } from '@/lib/margen';
import { desglosarPrecio, guardadoDesdeBase, guardadoDesdeFinal } from '@/lib/precio-itbis';
import { ITBIS_RATE, cn, formatCurrency } from '@/lib/utils';
import { motivoParaNoMarcarVehiculo } from '@/lib/motos';
import { useModules } from '@/context/modules-provider';
import { supabase } from '@/lib/supabase/client';
import { ProductImage, SUFIJO_THUMB } from '@/components/products/product-image';
import { PresentationsEditor } from '@/components/products/presentations-editor';
import { CountByPresentationDialog } from '@/components/products/count-by-presentation-dialog';
import {
  isSoldLoose, presentationsOf, productCodeError, validateDrafts, type PresentationDraft,
} from '@/lib/presentations';
import { optimizarImagen } from '@/lib/image-optim';
import { useReceta } from '@/hooks/use-recetas';
import { guardarReceta } from '@/lib/restaurante-api';
import { costoDeReceta } from '@/lib/recetas';
import { ArrowRightLeft, ImagePlus, Loader2, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';

interface ProductDialogProps {
  product?: Product;
  children?: React.ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

// Las presentaciones del producto como filas del formulario. Llevan el `id` para
// que el guardado actualice en vez de recrear (el historial de ventas conserva su vínculo).
const draftsOf = (p?: Product): PresentationDraft[] =>
  p ? presentationsOf(p).map((x) => ({ id: x.id, name: x.name, units: x.units, price: x.price, code: x.code ?? '' })) : [];

// Códigos que ya usan otros en la sucursal (clave en minúscula y recortada → nombre del
// dueño): los demás productos y las presentaciones de esos productos, más el código del
// propio producto tal como está escrito ahora. Una presentación no puede repetir el código
// de su producto: el escaneo no sabría si es la unidad suelta o la presentación.
function buildTakenCodes(products: Product[], selfId: string | undefined, ownCode: string, ownName: string) {
  const taken = new Map<string, string>();
  const add = (code: string | undefined, owner: string) => {
    const key = (code ?? '').trim().toLowerCase();
    if (key !== '' && !taken.has(key)) taken.set(key, owner);
  };
  add(ownCode, ownName.trim() || 'este producto');
  const others = products.filter((p) => p.id !== selfId);
  for (const p of others) add(p.code, p.name);
  for (const p of others) for (const x of p.presentations ?? []) add(x.code, p.name);
  return taken;
}

export function ProductDialog({ product, children, open: openProp, onOpenChange: onOpenChangeProp }: ProductDialogProps) {
  const { toast } = useToast();
  const { products, addProduct, updateProduct, savePresentations, archivedWithCode, reload: recargarProductos } = useProducts();
  const { suppliers } = useSuppliers();
  const { categories } = useCategories();
  const { locations } = useLocations();
  const { appUser, setActiveBranch } = useAuth();
  const { isModuleEnabled } = useModules();
  // Solo se pregunta con el módulo de e-CF encendido; sin él, el formulario no
  // toca el campo y el producto conserva lo que ya tenía.
  const showEsServicio = isModuleEnabled('ecf');
  const showVehicle = isModuleEnabled('motoprestamos') || !!product?.isVehicle;

  const isEditMode = !!product;
  // Soporta uso como wrapper con trigger propio (children) o como diálogo
  // controlado desde fuera (open/onOpenChange), p. ej. desde un menú de acciones.
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const open = openProp ?? uncontrolledOpen;
  const setOpen = onOpenChangeProp ?? setUncontrolledOpen;
  // La receta se lee solo con la ficha abierta: cada fila del Inventario monta su propio
  // diálogo (cerrado), y leerla por fila era una consulta por artículo para todos.
  const receta = useReceta(open && product ? { productId: product.id } : null);
  const tieneReceta = isEditMode && receta.lineas.length > 0;
  const costoReceta = costoDeReceta(receta.lineas.map((l) => ({ cantidad: l.cantidad, costo: l.costo })));
  const [quitandoReceta, setQuitandoReceta] = useState(false);
  const quitarReceta = async () => {
    if (!product) return;
    setQuitandoReceta(true);
    const r = await guardarReceta({ productId: product.id }, []);
    setQuitandoReceta(false);
    if (!r.ok) { toast({ title: 'No se pudo quitar la receta', description: r.error, variant: 'destructive' }); return; }
    toast({ title: 'Receta quitada' });
    receta.reload();
    void recargarProductos();
  };
  // Aviso al crear: lo mismo ya tiene existencias en otra sucursal. Mientras
  // se decide, el artículo espera aquí sin guardarse.
  const [enOtras, setEnOtras] = useState<ExistingElsewhere[]>([]);
  const [pendiente, setPendiente] = useState<Omit<Product, 'id'> | null>(null);
  const [comprobando, setComprobando] = useState(false);
  const [supplierId, setSupplierId] = useState<string>(product?.supplierId || '');
  const [categoryId, setCategoryId] = useState<string>(product?.categoryId || '');
  const [locationId, setLocationId] = useState<string>(product?.locationId || '');

  // La unidad decide si el producto admite cantidades fraccionadas, así que
  // existencias y cantidad mínima de mayoreo son controladas: su `step` cambia
  // con la unidad y un type="number" con 1.7 y step=1 queda inválido y bloquea
  // el submit con un mensaje nativo que no explica nada.
  const [unit, setUnit] = useState<UnitCode>(product?.unit ?? DEFAULT_UNIT_CODE);
  const [stockInput, setStockInput] = useState<string>(product ? formatQty(product.stock) : '');
  const [minQtyInput, setMinQtyInput] = useState<string>(
    product?.wholesaleMinQuantity != null ? formatQty(product.wholesaleMinQuantity) : ''
  );
  const allowsDecimals = unitAllowsDecimals(unit);
  // Las existencias tal como se cargaron en la ficha. Un ingrediente vendido con «Vender
  // igual» las tiene en negativo, o con decimales aunque se cuente por unidad: si al editar
  // no se tocan, no se validan, el campo no las frena y no se mandan (la base conserva las
  // suyas, también si una venta las movió con la ficha abierta). Si se tocan, las reglas
  // de siempre.
  const [stockCargado] = useState<string>(product ? formatQty(product.stock) : '');
  const stockTocado = !isEditMode || stockInput !== stockCargado;
  const stockFueraDeRango = (() => {
    const v = parseQtyInput(stockCargado);
    return Number.isFinite(v) && (v < 0 || (!allowsDecimals && !Number.isInteger(v)));
  })();
  const soltarStock = !stockTocado && stockFueraDeRango;
  // Platos preparados, servicios y tarifas: se venden siempre y no llevan
  // existencias, así que el formulario esconde stock, unidad y mayoreo.
  const [tracksStock, setTracksStock] = useState(product?.tracksStock ?? true);
  // Mientras se lee la receta (al abrir), lo guardado en el artículo: un plato con receta
  // lo tiene apagado, así que ni enseña ni manda existencias propias.
  const rastrea = (isEditMode && receta.loading ? (product?.tracksStock ?? true) : tracksStock) && !tieneReceta;
  // Motopréstamos: cada unidad se ingresa con su chasis y la base calcula las
  // existencias, así que el formulario no las pide.
  const [isVehicle, setIsVehicle] = useState(product?.isVehicle ?? false);

  // Presentaciones (paquete, caja…): viven en estado de React; el resto del
  // formulario se lee con FormData. Código, nombre y costo son campos sin controlar,
  // pero se reflejan aquí (`onChange`, sin tocar `defaultValue`) porque el editor
  // necesita saber el código del propio producto y el costo para el margen.
  const [drafts, setDrafts] = useState<PresentationDraft[]>(() => draftsOf(product));
  const [soldLoose, setSoldLoose] = useState(product ? isSoldLoose(product) : true);
  const [codeInput, setCodeInput] = useState(product?.code ?? '');
  // El aviso de código en uso sale al salir del campo (o al intentar guardar), no
  // mientras se teclea; desde ahí se actualiza al corregir. `codigoOcupado` es lo
  // que dijo la base (un archivado, o el trigger al guardar) para ese código.
  const [codeTouched, setCodeTouched] = useState(false);
  const [codigoOcupado, setCodigoOcupado] = useState<{ key: string; message: string } | null>(null);
  const codeRef = useRef<HTMLInputElement>(null);
  const [nameInput, setNameInput] = useState(product?.name ?? '');
  const [costInput, setCostInput] = useState(product?.cost != null ? String(product.cost) : '');

  // Ganancia sobre el costo (lib/margen.ts): costo, % y precio se mueven juntos.
  // Si cambias el % sale el precio; si cambias el precio sale el %; si cambias
  // el costo se respeta el último que escribiste y se recalcula el otro.
  const { branches } = useBranches();
  const sucursalActiva =
    branches.find((b) => b.id === appUser?.activeBranchId) ?? branches.find((b) => b.name === appUser?.branch);
  const itbisIncluido = !!sucursalActiva?.itbisIncluded;
  const [aplicaItbis, setAplicaItbis] = useState(!!product?.itbis);
  const [priceInput, setPriceInput] = useState(product?.price != null ? String(product.price) : '');
  const [marginInput, setMarginInput] = useState('');
  const mandaElMargen = useRef(false);
  // Cuál de las dos casillas de precio con ITBIS se está tecleando (ver más abajo).
  const escribiendo = useRef<'sin' | 'con' | null>(null);
  const factor = factorItbis(itbisIncluido, aplicaItbis, ITBIS_RATE);

  const margenDesde = (costo: string, precio: string, f: number) => {
    const g = gananciaDelPrecio(parseFloat(costo), parseFloat(precio), f);
    return g ? formatoPorcentaje(g.porcentaje) : '';
  };
  const precioDesde = (costo: string, margen: string, f: number) => {
    const p = precioConGanancia(parseFloat(costo), parseFloat(margen), f);
    return p != null ? String(p) : null;
  };
  // Recalcula lo que no manda, con el costo o el ITBIS nuevos.
  const recalcular = (costo: string, f: number) => {
    if (mandaElMargen.current) {
      escribiendo.current = null; setAvisoCobro(null); // el precio cambia desde fuera: las dos casillas se rederivan
      const p = precioDesde(costo, marginInput, f);
      if (p != null) setPriceInput(p);
    } else {
      setMarginInput(margenDesde(costo, priceInput, f));
    }
  };
  const onCostChange = (v: string) => { setCostInput(v); recalcular(v, factor); };
  const onAplicaItbisChange = (v: boolean) => {
    setAplicaItbis(v);
    setAvisoCobro(null);
    escribiendo.current = null;
    recalcular(costInput, factorItbis(itbisIncluido, v, ITBIS_RATE));
  };
  const onMarginChange = (v: string) => {
    setMarginInput(v);
    mandaElMargen.current = true;
    escribiendo.current = null; setAvisoCobro(null); // el precio cambia desde fuera: las dos casillas se rederivan
    const p = precioDesde(costInput, v, factor);
    if (p != null) setPriceInput(p);
  };
  const onPriceChange = (v: string) => {
    setPriceInput(v);
    mandaElMargen.current = false;
    setMarginInput(margenDesde(costInput, v, factor));
  };
  const ganancia = gananciaDelPrecio(parseFloat(costInput), parseFloat(priceInput), factor);

  // Precio con y sin ITBIS (lib/precio-itbis.ts). `priceInput` sigue siendo el
  // único precio que se guarda: sin ITBIS si la sucursal lo suma encima, con
  // ITBIS si lo trae incluido. Las dos casillas se derivan de él con la cuenta
  // de la caja, salvo la que se está escribiendo, que conserva lo tecleado
  // hasta salir de ella.
  // Mayoreo y presentaciones no llevan segunda casilla: solo se muestra lo que
  // cobrará la caja cuando la sucursal suma el ITBIS encima.
  const tasaItbisEncima = aplicaItbis && !itbisIncluido ? ITBIS_RATE : 0;
  const [wholesaleInput, setWholesaleInput] = useState(product?.wholesalePrice != null ? String(product.wholesalePrice) : '');
  const mayoreoConItbis = tasaItbisEncima > 0 && parseFloat(wholesaleInput) > 0
    ? desglosarPrecio(parseFloat(wholesaleInput), false, true, tasaItbisEncima)?.conItbis ?? null
    : null;
  const [sinItbisInput, setSinItbisInput] = useState('');
  const [conItbisInput, setConItbisInput] = useState('');
  const [avisoCobro, setAvisoCobro] = useState<number | null>(null);
  const desglose = desglosarPrecio(parseFloat(priceInput), itbisIncluido, aplicaItbis, ITBIS_RATE);
  useEffect(() => {
    if (escribiendo.current !== 'sin') setSinItbisInput(desglose ? String(desglose.sinItbis) : '');
    if (escribiendo.current !== 'con') setConItbisInput(desglose ? String(desglose.conItbis) : '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [priceInput, itbisIncluido, aplicaItbis, open]);
  const onPrecioConDesglose = (lado: 'sin' | 'con', v: string) => {
    escribiendo.current = lado;
    setAvisoCobro(null);
    if (lado === 'sin') setSinItbisInput(v); else setConItbisInput(v);
    const guardado = lado === 'sin'
      ? guardadoDesdeBase(parseFloat(v), itbisIncluido, ITBIS_RATE)
      : guardadoDesdeFinal(parseFloat(v), itbisIncluido, ITBIS_RATE);
    onPriceChange(guardado != null ? String(guardado) : '');
  };
  // Al salir, la casilla muestra lo que de verdad cobra la caja: con 2
  // decimales y el ITBIS encima no todo precio final existe (100 → 100.01).
  const onPrecioConDesgloseBlur = (lado: 'sin' | 'con') => {
    escribiendo.current = null;
    if (!desglose) return;
    if (lado === 'sin') { setSinItbisInput(String(desglose.sinItbis)); return; }
    const escrito = parseFloat(conItbisInput);
    if (Number.isFinite(escrito) && Math.abs(escrito - desglose.conItbis) >= 0.005) setAvisoCobro(desglose.conItbis);
    setConItbisInput(String(desglose.conItbis));
  };
  // Si las sucursales cargan con el diálogo ya abierto, el % se calculó sin
  // saber si el precio trae el ITBIS: se rehace, salvo que lo esté escribiendo.
  useEffect(() => {
    if (!open || mandaElMargen.current) return;
    setMarginInput(margenDesde(costInput, priceInput, factor));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itbisIncluido]);

  // Producto creado en este diálogo: si las presentaciones fallan, el diálogo sigue
  // abierto y reintentar tiene que actualizarlo, no crear otro igual.
  const [created, setCreated] = useState<Product | null>(null);

  // Cada vez que se abre, las presentaciones vuelven a lo guardado: si no, lo que se
  // escribió y se canceló reaparecería, y las filas recién guardadas no traerían su id.
  useEffect(() => {
    if (!open) return;
    setDrafts(draftsOf(product));
    setSoldLoose(product ? isSoldLoose(product) : true);
    setCodeInput(product?.code ?? '');
    setCodeTouched(false);
    setCodigoOcupado(null);
    setNameInput(product?.name ?? '');
    setCostInput(product?.cost != null ? String(product.cost) : '');
    setPriceInput(product?.price != null ? String(product.price) : '');
    setAplicaItbis(!!product?.itbis);
    setAvisoCobro(null);
    setWholesaleInput(product?.wholesalePrice != null ? String(product.wholesalePrice) : '');
    setIsVehicle(product?.isVehicle ?? false);
    escribiendo.current = null;
    {
      // Lo tecleado y cancelado no reaparece: las casillas vuelven al precio guardado.
      const d = desglosarPrecio(product?.price ?? NaN, itbisIncluido, !!product?.itbis, ITBIS_RATE);
      setSinItbisInput(d ? String(d.sinItbis) : '');
      setConItbisInput(d ? String(d.conItbis) : '');
    }
    setMarginInput(
      product
        ? margenDesde(String(product.cost ?? ''), String(product.price ?? ''),
            factorItbis(itbisIncluido, !!product.itbis, ITBIS_RATE))
        : '',
    );
    mandaElMargen.current = false;
    setCreated(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Sin filas, "no se vende suelto" no tiene sentido (la base lo rechaza).
  const effectiveSoldLoose = drafts.length === 0 ? true : soldLoose;
  const selfId = product?.id ?? created?.id;
  // Cada fila del inventario monta su propio diálogo: el mapa solo se arma con el diálogo abierto.
  const takenCodes = useMemo(
    () => (open ? buildTakenCodes(products, selfId, codeInput, nameInput) : new Map<string, string>()),
    [open, products, selfId, codeInput, nameInput],
  );
  // El código del producto no puede ser el de otro producto ni el de una
  // presentación de otro producto: el escaneo no sabría cuál es. La base aplica
  // la misma regla (trg_impedir_codigo_producto_repetido); aquí va el aviso
  // inmediato. Si al editar no se cambia el código, no se compara con otros
  // productos, para no trabar los repetidos que ya existían.
  const originalCode = product?.code ?? created?.code;
  const codeWarning = useMemo(
    () => (open ? productCodeError(codeInput, selfId, products, originalCode) : null),
    [open, products, selfId, codeInput, originalCode],
  );
  const keyOf = (code?: string) => (code ?? '').trim().toLowerCase();
  // Lo que dijo la base solo vale mientras el código siga siendo ese.
  const ocupadoPara = (code: string) =>
    codigoOcupado && codigoOcupado.key === keyOf(code) ? codigoOcupado.message : null;
  const codeMessage = codeTouched ? (codeWarning ?? ocupadoPara(codeInput)) : null;

  // Al salir del campo se muestra el aviso y, si los activos no lo tienen, se
  // pregunta a la base por los archivados. Si al editar no cambió el código, no
  // se pregunta: los repetidos de antes se pueden seguir editando.
  const onCodeBlur = async (value: string) => {
    setCodeTouched(true);
    const key = keyOf(value);
    if (key === '' || (selfId !== undefined && key === keyOf(originalCode))) return;
    if (productCodeError(value, selfId, products, originalCode)) return;
    if (codigoOcupado?.key === key) return;
    const archivado = await archivedWithCode(value);
    // Si mientras tanto se cambió el código, la respuesta ya no aplica.
    if (!archivado || keyOf(codeRef.current?.value) !== key) return;
    setCodigoOcupado({
      key,
      message: `El código «${value.trim()}» es de un artículo archivado («${archivado}»). Restáuralo desde Archivados en lugar de crear otro.`,
    });
  };
  const handleDraftsChange = (next: PresentationDraft[]) => {
    setDrafts(next);
    if (next.length === 0) setSoldLoose(true);
  };
  // Para "Contar por presentación": solo las filas completas y válidas para la unidad.
  const countable = drafts.flatMap((d) => {
    const name = d.name.trim();
    return name !== '' && d.units !== '' && d.units > 1 && (allowsDecimals || Number.isInteger(d.units))
      ? [{ name, units: d.units }]
      : [];
  });

  const handleUnitChange = (next: string) => {
    const nextUnit = normalizeUnitCode(next);
    setUnit(nextUnit);
    if (unitAllowsDecimals(nextUnit)) return;
    // Al pasar a una unidad contable no puede quedar stock fraccionado.
    const stockValue = parseQtyInput(stockInput);
    const minQtyValue = parseQtyInput(minQtyInput);
    const fixes: string[] = [];
    if (Number.isFinite(stockValue) && !Number.isInteger(stockValue)) {
      setStockInput(String(Math.round(stockValue)));
      fixes.push(`existencias a ${Math.round(stockValue)}`);
    }
    if (Number.isFinite(minQtyValue) && !Number.isInteger(minQtyValue)) {
      setMinQtyInput(String(Math.round(minQtyValue)));
      fixes.push(`cant. mín. mayoreo a ${Math.round(minQtyValue)}`);
    }
    if (fixes.length) {
      toast({
        title: `«${getUnit(nextUnit).plural}» no admite decimales`,
        description: `Se redondeó ${fixes.join(' y ')}. Revisa antes de guardar.`,
      });
    }
  };

  // Imagen: solo consideramos "real" una URL http/https/data; 'placeholder' o
  // ids de demo cuentan como "sin imagen" en el formulario.
  const initialImage = product?.image && /^(https?:|data:)/i.test(product.image) ? product.image : '';
  const [imageUrl, setImageUrl] = useState<string>(initialImage);
  const [uploading, setUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleUpload = async (file: File) => {
    const companyId = appUser?.impersonatedCompanyId || appUser?.companyId;
    if (!companyId) {
      toast({ title: 'Sin empresa activa', description: 'No se pudo determinar la empresa.', variant: 'destructive' });
      return;
    }
    if (!file.type.startsWith('image/')) {
      toast({ title: 'Archivo inválido', description: 'Selecciona una imagen.', variant: 'destructive' });
      return;
    }
    // El límite se mide sobre el archivo elegido, no sobre lo que subimos: lo
    // que sale de `optimizarImagen` pesa ~120 kB venga de donde venga. Es solo
    // un tope para no intentar decodificar un archivo absurdo en una tablet.
    if (file.size > 20 * 1024 * 1024) {
      toast({ title: 'Imagen muy grande', description: 'El máximo es 20 MB.', variant: 'destructive' });
      return;
    }
    setUploading(true);
    try {
      // Nunca subimos el original. Ver src/lib/image-optim.ts: una foto de
      // teléfono son 1.5 MB que después se sirven dentro de un recuadro de
      // 200 px, y eso fue lo que se comió el cupo de transferencia del plan.
      const { full, thumb, ext, mime } = await optimizarImagen(file);

      const id = crypto.randomUUID();
      // La ruta TIENE que empezar por el id de empresa: la policy del bucket
      // exige que la primera carpeta sea current_company_id().
      const path = `${companyId}/${id}.${ext}`;
      const pathThumb = `${companyId}/${id}${SUFIJO_THUMB}.${ext}`;

      // Un año de caché, y es seguro: el nombre lleva un UUID nuevo y subimos
      // con upsert:false, así que esta URL nunca cambiará de contenido. Con el
      // valor anterior (una hora) cada caja revalidaba el catálogo entero cada
      // hora, que es de donde salían las descargas repetidas de la misma foto.
      const opciones = { cacheControl: '31536000', upsert: false, contentType: mime };

      const [subidaFull, subidaThumb] = await Promise.all([
        supabase.storage.from('product-images').upload(path, full, opciones),
        supabase.storage.from('product-images').upload(pathThumb, thumb, opciones),
      ]);
      if (subidaFull.error) throw subidaFull.error;
      // Si falla solo la miniatura seguimos: `ProductImage` cae a la imagen
      // grande al recibir el 404. Peor sería dejar al producto sin foto.
      if (subidaThumb.error) {
        console.warn('No se pudo subir la miniatura:', subidaThumb.error.message);
      }

      const { data } = supabase.storage.from('product-images').getPublicUrl(path);
      setImageUrl(data.publicUrl);
      const kb = Math.round(full.size / 1024);
      toast({ title: 'Imagen subida', description: `Optimizada a ${kb} kB.` });
    } catch (err: any) {
      toast({ title: 'No se pudo subir', description: err?.message ?? 'Error al subir.', variant: 'destructive' });
    } finally {
      setUploading(false);
    }
  };

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);

    // Nunca parseInt sobre una cantidad: parseInt('1.7') es 1 en silencio.
    const stockValue = parseQtyInput(stockInput);
    const minQtyValue = minQtyInput.trim() === '' ? undefined : parseQtyInput(minQtyInput);
    const unitLabel = getUnit(unit).plural;

    // Un producto sin inventario no pide existencias ni unidad: se guarda en
    // cero y las validaciones de cantidad no aplican.
    // Marcarlo como vehículo pide existencias en 0 y sin presentaciones, y con el
    // interruptor encendido esos campos no se ven: se dice qué hacer.
    const noVehiculo = motivoParaNoMarcarVehiculo({
      eraVehiculo: !!product?.isVehicle, esVehiculo: isVehicle, stock: product?.stock ?? 0, presentaciones: drafts.length,
    });
    if (noVehiculo) {
      toast({ title: 'Todavía no se puede marcar como vehículo', description: noVehiculo, variant: 'destructive' });
      return;
    }
    if (rastrea && !isVehicle) {
      // Sin tocar, las existencias no se validan ni se mandan (ver stockCargado).
      if (stockTocado && (!Number.isFinite(stockValue) || stockValue < 0)) {
        toast({ title: 'Existencias inválidas', description: 'Escribe una cantidad válida mayor o igual que cero.', variant: 'destructive' });
        return;
      }
      if (stockTocado && !allowsDecimals && !Number.isInteger(stockValue)) {
        toast({ title: 'Cantidad inválida', description: `«${unitLabel}» solo admite cantidades enteras.`, variant: 'destructive' });
        return;
      }
      if (minQtyValue !== undefined) {
        if (!Number.isFinite(minQtyValue) || minQtyValue < 0) {
          toast({ title: 'Cantidad mínima inválida', description: 'Escribe una cantidad válida o deja el campo vacío.', variant: 'destructive' });
          return;
        }
        if (!allowsDecimals && !Number.isInteger(minQtyValue)) {
          toast({ title: 'Cantidad inválida', description: `«${unitLabel}» solo admite cantidades enteras.`, variant: 'destructive' });
          return;
        }
      }
    }

    // El código y las presentaciones se validan antes de guardar nada: si algo está
    // mal, no se guarda ni el producto. Un producto sin inventario se guarda en 'und'.
    const codigo = (formData.get('code') as string) ?? '';
    const codeError = productCodeError(codigo, selfId, products, originalCode) ?? ocupadoPara(codigo);
    if (codeError) {
      setCodeTouched(true);
      codeRef.current?.focus();
      toast({ title: 'Código en uso', description: `${codeError} No se puede guardar con un código en uso.`, variant: 'destructive' });
      return;
    }
    const presentationError = validateDrafts(drafts, {
      productName: ((formData.get('name') as string) ?? '').trim(),
      decimals: rastrea && allowsDecimals,
      soldLoose: effectiveSoldLoose,
      takenCodes: buildTakenCodes(
        products, selfId, (formData.get('code') as string) ?? '', (formData.get('name') as string) ?? '',
      ),
    });
    if (presentationError) {
      toast({ title: 'Revisa las presentaciones', description: presentationError, variant: 'destructive' });
      return;
    }

    // We omit 'id' because Firestore/Supabase will generate it for new documents.
    const productData: Omit<Product, 'id'> = {
      code: formData.get('code') as string,
      categoryId: (categoryId && categoryId !== 'none') ? categoryId : undefined,
      name: formData.get('name') as string,
      description: formData.get('description') as string || undefined,
      supplierId: (supplierId && supplierId !== 'none') ? supplierId : undefined,
      price: parseFloat(formData.get('price') as string),
      cost: parseFloat(formData.get('cost') as string),
      itbis: formData.get('itbis') === 'on',
      // Un vehículo no manda existencias (productToRow las omite): las cuenta la base. Sin
      // tocarlas al editar tampoco se mandan (guardar las quita); aquí van las de la ficha.
      stock: isVehicle ? (product?.stock ?? 0)
        : rastrea ? (stockTocado ? normalizeQty(stockValue, unit) : (product?.stock ?? 0))
        : 0,
      unit: rastrea && !isVehicle ? unit : DEFAULT_UNIT_CODE,
      tracksStock: rastrea || isVehicle,
      ...(showVehicle ? { isVehicle } : {}),
      ...(showEsServicio ? { esServicio: formData.get('esServicio') === 'on' } : {}),
      locationId: (locationId && locationId !== 'none') ? locationId : undefined,
      wholesalePrice: rastrea && !isVehicle && formData.get('wholesalePrice') ? parseFloat(formData.get('wholesalePrice') as string) : undefined,
      wholesaleMinQuantity: !rastrea || isVehicle || minQtyValue === undefined ? undefined : normalizeQty(minQtyValue, unit),
      image: imageUrl.trim() || 'placeholder',
    };

    // Cada sucursal tiene su inventario y puede comprar lo mismo por su
    // cuenta, así que esto es solo un aviso: si la mercancía en realidad salió
    // de otra sucursal, crearla aquí deja sin descontar la de allá. Se ofrece
    // ir a transferirla; crear igual sigue siendo posible.
    if (!isEditMode && !created && productData.tracksStock && appUser?.activeBranchId) {
      setComprobando(true);
      const encontrados = await findInOtherBranches(appUser.activeBranchId, productData.code ?? '', productData.name);
      setComprobando(false);
      if (encontrados.length > 0) {
        setEnOtras(encontrados);
        setPendiente(productData);
        return;
      }
    }

    await guardar(productData, rastrea && !isVehicle && !stockTocado);
  };

  // `sinExistencias`: al editar, las existencias no se tocaron y no se mandan.
  const guardar = async (productData: Omit<Product, 'id'>, sinExistencias = false) => {
    // El producto tal como quedó guardado (con su id), para las presentaciones.
    let saved: Product;
    try {
      // Si ya se creó en este diálogo (las presentaciones fallaron y se reintenta),
      // se actualiza ese mismo en vez de crear otro.
      const existing = product ?? created;
      if (existing) {
        // Se parte del producto original: productData solo trae lo que hay en el
        // formulario, y productToRow manda como null todo lo ausente. Sin esto,
        // editar el precio borraba la fecha de ingreso del artículo.
        saved = { ...existing, ...productData, id: existing.id };
        await updateProduct(saved, { sinExistencias });
      } else {
        saved = await addProduct(productData);
        setCreated(saved);
      }
    } catch (error: any) {
       console.error("Failed to save product: ", error);
       // La base rechaza los códigos repetidos (también contra archivados, que el
       // formulario no ve) con un mensaje listo para enseñar.
       const codigoRepetido = typeof error?.hint === 'string' && error.hint.startsWith('codigo_duplicado');
       if (codigoRepetido) {
         // El aviso queda también debajo del campo, hasta que se cambie el código.
         setCodigoOcupado({ key: keyOf(productData.code), message: error.message });
         setCodeTouched(true);
         codeRef.current?.focus();
       }
       // Los rechazos de la base escritos para el usuario (P0001: raise exception),
       // como los del guardia de vehículos, se muestran tal cual.
       const mensajeDeLaBase = error?.code === 'P0001' && typeof error?.message === 'string';
       toast({
         title: codigoRepetido ? 'Código en uso' : 'Error al guardar',
         description: codigoRepetido || mensajeDeLaBase ? error.message : 'No se pudo guardar el producto. Inténtalo de nuevo.',
         variant: 'destructive',
       });
       return;
    }

    // Las presentaciones van aparte y en una sola transacción. Solo se llaman si el
    // producto tiene o tenía presentaciones, o si cambió "se vende suelto": un
    // producto sin presentaciones se guarda sin ninguna llamada de más.
    const hadPresentations = (saved.presentations?.length ?? 0) > 0;
    const soldLooseChanged = effectiveSoldLoose !== isSoldLoose(saved);
    if (drafts.length > 0 || hadPresentations || soldLooseChanged) {
      try {
        await savePresentations(saved.id, effectiveSoldLoose, drafts);
      } catch (error: any) {
        console.error("Failed to save presentations: ", error);
        // El producto ya quedó guardado: el diálogo sigue abierto para corregir y reintentar.
        toast({
          title: 'No se guardaron las presentaciones',
          description: `El producto sí se guardó. ${error?.message ?? 'Inténtalo de nuevo.'}`,
          variant: 'destructive',
        });
        return;
      }
    }

    toast(isEditMode
      ? { title: `Producto actualizado`, description: `El producto '${productData.name}' ha sido actualizado.` }
      : { title: `Producto añadido`, description: `El producto '${productData.name}' ha sido añadido al catálogo.` });
    setOpen(false); // Close the dialog on successful submit
  };

  const cerrarAviso = () => { setEnOtras([]); setPendiente(null); };

  const crearDeTodosModos = async () => {
    const data = pendiente;
    cerrarAviso();
    if (data) await guardar(data);
  };

  // Hay que estar en la sucursal que tiene el artículo para mandarlo: se
  // cambia a ella y se abre Inventario con el envío ya armado hacia esta.
  const irATransferir = (e: ExistingElsewhere) => {
    const destino = appUser?.activeBranchId;
    setActiveBranch(e.branchId, e.branchName);
    setTimeout(() => { window.location.href = transferLink(e.productId, destino); }, 100);
  };
  const puedeIrA = (e: ExistingElsewhere) =>
    e.canTransfer && !!appUser?.branches?.some((b) => b.id === e.branchId);
  
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {children && <DialogTrigger asChild>{children}</DialogTrigger>}
      <DialogContent className="sm:max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{isEditMode ? 'Editar Producto' : 'Añadir Producto'}</DialogTitle>
          <DialogDescription>
            {isEditMode ? 'Edita los detalles del producto.' : 'Añade un nuevo producto al catálogo.'}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit}>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 py-4">
            <div className="flex flex-col gap-2 md:col-span-2">
              <Label>Imagen del producto</Label>
              <div className="flex items-start gap-4">
                <div className="relative h-24 w-24 flex-shrink-0 overflow-hidden rounded-md border bg-muted">
                  {imageUrl ? (
                    <>
                      <ProductImage image={imageUrl} alt="Vista previa" fill />
                      <button
                        type="button"
                        onClick={() => setImageUrl('')}
                        className="absolute right-1 top-1 rounded-full bg-black/60 p-0.5 text-white hover:bg-black/80"
                        title="Quitar imagen"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </>
                  ) : (
                    <div className="flex h-full w-full items-center justify-center text-muted-foreground">
                      <ImagePlus className="h-7 w-7" />
                    </div>
                  )}
                </div>
                <div className="flex flex-1 flex-col gap-2">
                  <Input
                    type="url"
                    placeholder="Pega una URL de imagen (https://…)"
                    value={imageUrl}
                    onChange={(e) => setImageUrl(e.target.value)}
                  />
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={uploading}
                      onClick={() => fileInputRef.current?.click()}
                    >
                      {uploading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <ImagePlus className="mr-2 h-4 w-4" />}
                      {uploading ? 'Subiendo…' : 'Subir archivo'}
                    </Button>
                    <span className="text-xs text-muted-foreground">o pega un enlace · máx 5 MB</span>
                  </div>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => { const f = e.target.files?.[0]; if (f) handleUpload(f); e.target.value = ''; }}
                  />
                </div>
              </div>
            </div>

            <div className="flex flex-col gap-2">
              <Label htmlFor="code">Código</Label>
              <Input
                id="code"
                name="code"
                ref={codeRef}
                defaultValue={product?.code}
                onChange={(e) => setCodeInput(e.target.value)}
                onBlur={(e) => onCodeBlur(e.target.value)}
                aria-invalid={!!codeMessage}
                aria-describedby={codeMessage ? 'code-error' : undefined}
                className={cn(codeMessage && 'border-destructive focus-visible:ring-destructive')}
                required
              />
              {codeMessage && (
                <p id="code-error" role="alert" className="text-xs text-destructive">
                  {codeMessage} No se puede guardar con un código en uso.
                </p>
              )}
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="categoryId">Categoría</Label>
              <Select value={categoryId} onValueChange={setCategoryId}>
                <SelectTrigger id="categoryId">
                  <SelectValue placeholder="Seleccione una categoría..." />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Ninguna / Sin asignar</SelectItem>
                  {categories.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            
            <div className="flex flex-col gap-2 md:col-span-2">
              <Label htmlFor="name">Nombre</Label>
              <Input id="name" name="name" defaultValue={product?.name} onChange={(e) => setNameInput(e.target.value)} required />
            </div>
            
            <div className="flex flex-col gap-2 md:col-span-2">
              <Label htmlFor="description">Descripción</Label>
              <Textarea id="description" name="description" defaultValue={product?.description} rows={2} />
            </div>

            <div className="flex flex-col gap-2 md:col-span-2">
              <Label htmlFor="supplierId">Proveedor</Label>
              <Select value={supplierId} onValueChange={setSupplierId}>
                <SelectTrigger>
                  <SelectValue placeholder="Seleccione un proveedor..." />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Ninguno / Sin asignar</SelectItem>
                  {suppliers.map(s => (
                    <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="grid gap-4 sm:grid-cols-3 md:col-span-2">
              <div className="flex flex-col gap-2">
                <Label htmlFor="cost">{tieneReceta ? 'Costo según receta' : 'Precio Compra (Costo)'}</Label>
                {/* Cada rama con su key: una es controlada (receta) y la otra no; sin key React
                    reusa el mismo input y avisa al cambiar de una a otra (al cargar o quitar la receta). */}
                {tieneReceta ? (
                  <Input key="cost-receta" id="cost" name="cost" type="number" step="0.01" value={costoReceta} readOnly />
                ) : (
                  <Input key="cost-manual" id="cost" name="cost" type="number" step="0.01" defaultValue={product?.cost} onChange={(e) => onCostChange(e.target.value)} required/>
                )}
              </div>
              <div className="flex flex-col gap-2">
                <Label htmlFor="margin">Ganancia %</Label>
                <Input
                  id="margin" type="number" step="0.01" inputMode="decimal" placeholder="Ej. 30"
                  value={marginInput} onChange={(e) => onMarginChange(e.target.value)}
                  aria-describedby="margin-hint"
                />
              </div>
              {aplicaItbis ? (
                // El precio que se guarda viaja oculto; las dos casillas de abajo lo derivan.
                <input type="hidden" name="price" value={priceInput} />
              ) : (
                <div className="flex flex-col gap-2">
                  <Label htmlFor="price">Precio Venta</Label>
                  <Input id="price" name="price" type="number" min="0" step="0.01" value={priceInput} onChange={(e) => onPriceChange(e.target.value)} required/>
                </div>
              )}
              <div className="flex items-center space-x-2 sm:col-span-3">
                <Checkbox id="itbis" name="itbis" checked={aplicaItbis} onCheckedChange={(v) => onAplicaItbisChange(v === true)} />
                <label htmlFor="itbis" className="text-sm font-medium leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70">
                  Aplica ITBIS ({formatoPorcentaje(ITBIS_RATE * 100)} %)
                </label>
              </div>
              {aplicaItbis && (
                <>
                  <div className="flex flex-col gap-2">
                    <Label htmlFor="priceSinItbis">Precio de venta sin ITBIS</Label>
                    <Input
                      id="priceSinItbis" type="number" min="0" step="0.01" inputMode="decimal"
                      value={sinItbisInput}
                      onChange={(e) => onPrecioConDesglose('sin', e.target.value)}
                      onBlur={() => onPrecioConDesgloseBlur('sin')}
                      required
                    />
                  </div>
                  <div className="flex flex-col gap-2">
                    <Label>+ ITBIS</Label>
                    <div className="flex h-10 items-center rounded-md border bg-muted px-3 text-sm text-muted-foreground" aria-live="polite">
                      {desglose ? formatCurrency(desglose.itbis) : '—'}
                    </div>
                  </div>
                  <div className="flex flex-col gap-2">
                    <Label htmlFor="priceConItbis">= Precio de venta con ITBIS</Label>
                    <Input
                      id="priceConItbis" type="number" min="0" step="0.01" inputMode="decimal"
                      value={conItbisInput}
                      onChange={(e) => onPrecioConDesglose('con', e.target.value)}
                      onBlur={() => onPrecioConDesgloseBlur('con')}
                      aria-describedby="precio-itbis-hint"
                      required
                    />
                  </div>
                  <p id="precio-itbis-hint" className="-mt-2 text-xs text-muted-foreground sm:col-span-3">
                    Escribe el precio de venta con o sin ITBIS y el otro se calcula solo.
                    {avisoCobro != null && (
                      <span className="font-medium text-foreground">
                        {' '}Con 2 decimales la caja cobra {formatCurrency(avisoCobro)}.
                      </span>
                    )}
                  </p>
                </>
              )}
              <p id="margin-hint" className="-mt-2 text-xs text-muted-foreground sm:col-span-3">
                {ganancia ? (
                  <span className={cn(ganancia.monto < 0 && 'font-medium text-destructive')}>
                    {ganancia.monto < 0 ? 'Pierdes' : 'Ganas'} {formatCurrency(Math.abs(ganancia.monto))} por unidad
                    {aplicaItbis ? ' (sin ITBIS)' : ''}.
                  </span>
                ) : (
                  'Pon el costo y el % de ganancia para calcular el precio, o el precio para ver cuánto ganas.'
                )}
              </p>
            </div>

            <div className="flex items-center justify-between gap-4 rounded-lg border p-3 md:col-span-2">
              <div>
                <p className="text-sm font-medium">Maneja existencias</p>
                <p className="text-xs text-muted-foreground">
                  Apágalo para platos preparados, servicios o tarifas: se venden siempre,
                  no descuentan inventario y nunca aparecen agotados.
                </p>
              </div>
              {/* Quieto mientras se lee la receta: hasta saber si la tiene, rastrea sigue a lo
                  guardado en el artículo (un plato con receta lo tiene apagado). */}
              <Switch checked={rastrea || isVehicle} disabled={isVehicle || tieneReceta || !!receta.error || receta.loading} onCheckedChange={setTracksStock} />
            </div>

            {receta.error && (
              <p role="alert" className="text-sm font-medium text-destructive md:col-span-2">No se pudo leer la receta de este artículo: {receta.error}</p>
            )}

            {tieneReceta && (
              <div className="space-y-2 rounded-lg border p-3 md:col-span-2">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-sm font-medium">Receta</p>
                  <Button type="button" variant="outline" size="sm" className="text-destructive" disabled={quitandoReceta} onClick={quitarReceta}>Quitar receta</Button>
                </div>
                <p className="text-xs text-muted-foreground">Este artículo tiene receta. Quita la receta para manejar sus existencias.</p>
                <ul className="space-y-1 text-sm">
                  {receta.lineas.map((l) => (
                    <li key={l.ingredienteId} className="flex justify-between gap-2">
                      <span>{l.nombre}{l.archivado && <span className="ml-2 text-xs text-muted-foreground">archivado</span>}</span>
                      <span className="text-muted-foreground">{l.cantidad} {getUnit(l.unidad).short}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {showVehicle && (
              <div className="flex items-center justify-between gap-4 rounded-lg border p-3 md:col-span-2">
                <div>
                  <p className="text-sm font-medium">Es un vehículo (cada unidad con su chasis)</p>
                  <p className="text-xs text-muted-foreground">
                    {isVehicle
                      ? `Existencias: ${product?.stock ?? 0} ${(product?.stock ?? 0) === 1 ? 'unidad disponible' : 'unidades disponibles'} (se ingresan desde Vehículos).`
                      : 'Para motos y otros vehículos: cada unidad se ingresa con su chasis y se elige al vender.'}
                  </p>
                  {(() => {
                    const aviso = motivoParaNoMarcarVehiculo({
                      eraVehiculo: !!product?.isVehicle, esVehiculo: isVehicle, stock: product?.stock ?? 0, presentaciones: drafts.length,
                    });
                    return aviso ? <p className="mt-1 text-xs font-medium text-destructive">{aviso}</p> : null;
                  })()}
                </div>
                <Switch checked={isVehicle} onCheckedChange={setIsVehicle} />
              </div>
            )}

            {rastrea && !isVehicle && (
            <>
            <div className="flex flex-col gap-2">
              <Label htmlFor="stock">Existencias ({getUnit(unit).short})</Label>
              <Input
                id="stock"
                name="stock"
                type="number"
                // Cargadas en negativo o con decimales en una unidad contable y sin tocar:
                // el navegador no frena el guardado por ellas.
                min={soltarStock ? undefined : '0'}
                step={soltarStock ? 'any' : allowsDecimals ? '0.001' : '1'}
                value={stockInput}
                onChange={(e) => setStockInput(e.target.value)}
                required
              />
              {countable.length > 0 && (
                <CountByPresentationDialog
                  unit={unit}
                  presentations={countable}
                  onApply={(total) => setStockInput(formatQty(total))}
                />
              )}
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="unit">Unidad de medida</Label>
              <Select value={unit} onValueChange={handleUnitChange}>
                <SelectTrigger id="unit"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectLabel>Se venden por pieza (solo enteros)</SelectLabel>
                    {UNITS.filter((u) => u.group === 'contable').map((u) => (
                      <SelectItem key={u.code} value={u.code}>{u.singular} ({u.short})</SelectItem>
                    ))}
                  </SelectGroup>
                  <SelectGroup>
                    <SelectLabel>Se venden por medida (admiten decimales)</SelectLabel>
                    {UNITS.filter((u) => u.group === 'medible').map((u) => (
                      <SelectItem key={u.code} value={u.code}>{u.singular} ({u.short})</SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </div>
            </>
            )}
            {showEsServicio && (
            <div className="flex flex-col justify-center gap-2 md:col-span-2">
              <Label htmlFor="esServicio" className="mb-1">Factura electrónica (e-CF)</Label>
              <div className="flex items-center space-x-2 h-10">
                <Checkbox id="esServicio" name="esServicio" defaultChecked={product?.esServicio} />
                <label htmlFor="esServicio" className="text-sm font-medium leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70">
                  Es un servicio
                </label>
              </div>
              <p className="text-xs text-muted-foreground">
                Márcalo si lo que vendes no es mercancía: en el comprobante electrónico sale como servicio.
              </p>
            </div>
            )}

            <div className="flex flex-col gap-2 md:col-span-2">
              <Label htmlFor="locationId">Ubicación</Label>
              <Select value={locationId} onValueChange={setLocationId}>
                <SelectTrigger id="locationId">
                  <SelectValue placeholder="Seleccione una ubicación..." />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Ninguna / Sin asignar</SelectItem>
                  {locations.map((l) => (
                    <SelectItem key={l.id} value={l.id}>
                      {l.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {rastrea && !isVehicle && (
              <>
                <div className="flex flex-col gap-2">
                  <Label htmlFor="wholesalePrice">Precio Mayoreo</Label>
                  <Input
                    id="wholesalePrice" name="wholesalePrice" type="number" step="0.01"
                    value={wholesaleInput} onChange={(e) => setWholesaleInput(e.target.value)}
                  />
                  {mayoreoConItbis != null && (
                    <p className="text-xs text-muted-foreground">con ITBIS: {formatCurrency(mayoreoConItbis)}</p>
                  )}
                </div>
                <div className="flex flex-col gap-2">
                  <Label htmlFor="wholesaleMinQuantity">Cant. Mín. Mayor. ({getUnit(unit).short})</Label>
                  <Input
                    id="wholesaleMinQuantity"
                    name="wholesaleMinQuantity"
                    type="number"
                    min="0"
                    step={allowsDecimals ? '0.001' : '1'}
                    value={minQtyInput}
                    onChange={(e) => setMinQtyInput(e.target.value)}
                  />
                </div>
              </>
            )}

            <div className={isVehicle ? 'hidden' : 'md:col-span-2'}>
              <PresentationsEditor
                unit={rastrea ? unit : DEFAULT_UNIT_CODE}
                cost={parseFloat(costInput)}
                factorItbis={factor}
                tasaItbisEncima={tasaItbisEncima}
                drafts={drafts}
                onChange={handleDraftsChange}
                soldLoose={effectiveSoldLoose}
                onSoldLooseChange={setSoldLoose}
                takenCodes={takenCodes}
              />
            </div>
          </div>
          
          <DialogFooter className="mt-4">
             <DialogClose asChild>
                <Button type="button" variant="secondary">Cancelar</Button>
            </DialogClose>
            <Button type="submit" disabled={comprobando}>
              {comprobando && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Guardar Cambios
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>

      <AlertDialog open={enOtras.length > 0} onOpenChange={(o) => { if (!o) cerrarAviso(); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Este artículo ya existe en otra sucursal</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-3">
                <p>
                  Cada sucursal lleva su propio inventario. Si esta sucursal lo compró por su cuenta,
                  créalo normalmente. Pero si la mercancía salió de la otra sucursal, no la crees aquí:
                  transfiérela desde allá, para que allá se descuente lo que salió.
                </p>
                <ul className="space-y-2">
                  {enOtras.map((e) => (
                    <li key={e.productId} className="rounded-md border p-2 text-foreground">
                      <p className="font-medium">{e.branchName}: {formatQuantity(e.stock, e.unit)}</p>
                      <p className="text-xs text-muted-foreground break-words">
                        {e.productName}{e.productCode ? ` · ${e.productCode}` : ''}
                      </p>
                      {puedeIrA(e) && (
                        <Button type="button" size="sm" variant="outline" className="mt-2" onClick={() => irATransferir(e)}>
                          <ArrowRightLeft className="mr-1.5 h-4 w-4" />
                          Ir a {e.branchName} y transferir
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
                {!enOtras.some(puedeIrA) && (
                  <p className="text-xs">
                    Tu usuario no puede transferir desde esa sucursal: pídeselo a quien la administra.
                  </p>
                )}
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={crearDeTodosModos}>Crear de todos modos</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Dialog>
  );
}
