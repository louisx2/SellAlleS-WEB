'use client';

import { useEffect, useRef, useState } from 'react';
import { useCart, getEffectiveUnitPrice } from '@/context/cart-provider';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { formatCurrency, isUuid, ITBIS_RATE } from '@/lib/utils';
import { formatLineQty } from '@/lib/line-format';
import { useToast } from '@/hooks/use-toast';
import type { Sale, FinancingDetails, NcfType, Customer } from '@/lib/types';
import { useProducts } from '@/context/product-provider';
import { useSales } from '@/context/sales-provider';
import { useCustomers } from '@/context/customer-provider';
import { FinancingDialog } from './financing-dialog';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Separator } from '../ui/separator';
import { Textarea } from '../ui/textarea';
import Link from 'next/link';
import { useAuth } from '@/context/auth-provider';
import { useModules } from '@/context/modules-provider';
import { useFinancingSettings } from '@/hooks/use-financing-settings';
import { useCaja } from '@/context/caja-provider';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { useCompanyProfile } from '@/context/company-profile-provider';
import { IncluirDatosCliente } from './incluir-datos-cliente';
import { clienteVigente } from '@/lib/datos-cliente';
import { useNcfAvailability } from '@/hooks/use-ncf-availability';
import { supabase } from '@/lib/supabase/client';
import { esEcf, ecfFaltaRncCliente, cantidadExcedeDecimalesEcf, redondearCantidadEcf } from '@/lib/ecf';
import { consumoPideCedula } from '@/lib/dgii-607';
import { ventaExentaDeItbis } from '@/lib/totales-venta';
import { RncDelComprador } from './rnc-del-comprador';
import { debeVaciarRecibidos, reinicioAlCambiarCliente, montoAlCambiarTotal } from '@/lib/checkout-reinicio';
import { Loader2 } from 'lucide-react';
import { useVendedores } from '@/hooks/use-vendedores';
import { vaPorRecetas } from '@/lib/recetas';
import { useRecetasDelPos } from './vender-igual-carrito';
import { SelectorVendedor } from './selector-vendedor';
import { usePermission } from '@/hooks/use-permission';
import { idsDeRecibidos, useTiposDeRecibido } from '@/hooks/use-recibidos';
import { aCobrar, errorDePlazo, errorDeRecibidos, FALTA_CEDULA, totalRecibido, type TradeInDraft } from '@/lib/parte-de-pago';
import { aplicarRegla, CAMBIO_DE_CALCULO } from '@/lib/comprobante-compra';
import { documentoDeEntrega } from '@/lib/rnc';
import { useReglaDeCompra, useSituacionDgii } from '@/hooks/use-comprobantes-compra';
import { CedulaDeQuienEntrega } from '@/components/compras/cedula-de-quien-entrega';
import { RecibirArticuloDialog } from '@/components/recibidos/recibir-articulo-dialog';
import { subirFotoDeRecibido } from '@/components/recibidos/fotos-recibido';
import { DescuentoDeRecibido } from '@/components/compras/descuento-de-recibido';

interface CheckoutDialogProps {
  isOpen: boolean;
  onOpenChange: (isOpen: boolean) => void;
  /** `incluirDatosCliente`: lo que el cajero marcó en la casilla; la factura que
   *  se abre después arranca con eso. `hotel`: el cobro era de una estadía, y si se
   *  abrió desde «Dar salida», o del depósito de una reserva (el recibo lleva de vuelta). */
  onSaleComplete: (sale: Sale, opciones: OpcionesDelRecibo) => void;
}

export type OpcionesDelRecibo = {
  incluirDatosCliente: boolean;
  hotel?: VueltaAHotel;
};

/** A dónde lleva de vuelta el recibo: a la estadía o a la reserva, siempre una de las dos. */
export type VueltaAHotel =
  | { stayId: string; reservaId?: never; darSalida: boolean }
  | { reservaId: string; stayId?: never; darSalida: false };

export function CheckoutDialog({ isOpen, onOpenChange, onSaleComplete }: CheckoutDialogProps) {
  const {
    activeCart, calcularCobro, bloqueoDelCobro, itbisIncluded,
    totalDiscount, createSale, completeSale, setSelectedCustomer, updateQuantity,
  } = useCart();
  const { reload: reloadProducts } = useProducts();
  const { addSale: addSaleToContext } = useSales();
  const { customers, reload: reloadCustomers } = useCustomers();
  const { appUser } = useAuth();
  const { isModuleEnabled } = useModules();
  const { cashBlocked } = useCaja();
  const branchFinancing = useFinancingSettings();
  // Los métodos de venta a plazo solo se ofrecen si la empresa tiene el módulo
  // activo (se configura en Plataforma → Módulos). Mantiene el checkout
  // consistente con lo que aparece en el menú.
  const creditEnabled = isModuleEnabled('credit');
  // Comisiones: el cobro pregunta quién vendió. Sin el módulo no se pregunta y
  // la base deja la venta a nombre de quien cobra.
  const comisionesActivas = isModuleEnabled('commissions');
  const { vendedores } = useVendedores(comisionesActivas && isOpen);
  const [sellerId, setSellerId] = useState<string | undefined>(undefined);
  // Dos interruptores, como la caja: el módulo dice si la EMPRESA financia, y
  // `financingEnabled` de la sucursal si esta en concreto lo hace. El trigger
  // de la base rechaza igual la venta, esto solo evita ofrecer lo que no es.
  const financingEnabled = isModuleEnabled('financing') && branchFinancing.financingEnabled;
  const [paymentMethod, setPaymentMethod] = useState<'cash' | 'card' | 'transfer' | 'credit' | 'financing'>('cash');
  const [amountPaid, setAmountPaid] = useState<number | string>('');
  const [paymentReference, setPaymentReference] = useState('');
  // Método y referencia del abono inicial en ventas a crédito.
  const [downPaymentMethod, setDownPaymentMethod] = useState<'cash' | 'card' | 'transfer'>('cash');
  const [downPaymentReference, setDownPaymentReference] = useState('');
  // Artículos recibidos como parte de pago (módulo `trade-in`). `amountPaid` sigue siendo solo dinero.
  const puedeRecibir = usePermission('trade-in', 'create') && isModuleEnabled('trade-in');
  const { tipos: tiposDeRecibido, reload: reloadTipos } = useTiposDeRecibido(puedeRecibir && isOpen);
  // Como se escribieron, con el valor acordado. Lo que se cobra sale de `recibidos`.
  const [escritos, setEscritos] = useState<TradeInDraft[]>([]);
  const [recibirAbierto, setRecibirAbierto] = useState(false);
  const [saleNotes, setSaleNotes] = useState('');
  const [incluirDatosCliente, setIncluirDatosCliente] = useState(false);
  const [change, setChange] = useState(0);
  // Guardar la venta tarda: inserta en la base, relee inventario y a veces
  // clientes. En ese hueco el cajero cree que no respondió y vuelve a tocar.
  // El ref frena el segundo toque en el acto —el estado de React no llega a
  // tiempo si los dos clics caen en el mismo tick, que es justo lo que hace un
  // doble toque en una tableta—, y `guardandoVenta` es solo para la pantalla.
  const ventaEnCurso = useRef(false);
  const [guardandoVenta, setGuardandoVenta] = useState(false);
  const { toast } = useToast();
  const [isFinancingOpen, setFinancingOpen] = useState(false);
  const [selectedBank, setSelectedBank] = useState('Banreservas');
  const [selectedDownPaymentBank, setSelectedDownPaymentBank] = useState('Banreservas');
  // Comprobante fiscal: se emite solo si el cliente lo pide, para no quemar un
  // número autorizado por DGII en cada venta de mostrador.
  const { profile: companyProfile } = useCompanyProfile();
  const [ncfRequested, setNcfRequested] = useState(false);
  const [ncfType, setNcfType] = useState<NcfType>('consumer');
  // Con e-CF activo no hay venta sin comprobante: no se pide, se elige el tipo.
  // El servidor lo exige igual (set_sale_ncf), esto solo lo refleja en pantalla.
  const ecfActiva = !!companyProfile?.ecfActiva;
  const ncfPedido = ecfActiva || ncfRequested;
  const NCF_TIPO_LABEL: Record<NcfType, string> = ecfActiva
    ? {
        consumer: 'Consumidor Final (E32)',
        fiscal: 'Crédito Fiscal (E31)',
        gubernamental: 'Gubernamental (E45)',
        regimen_especial: 'Régimen Especial (E44)',
      }
    : {
        consumer: 'Consumidor Final (B02)',
        fiscal: 'Crédito Fiscal (B01)',
        gubernamental: 'Gubernamental (B15)',
        regimen_especial: 'Régimen Especial (B14)',
      };
  // Desde la fecha de corte la serie B ya no se emite (la base la rechaza): sin
  // e-CF la casilla de NCF desaparece. Si la consulta falla se deja como hoy.
  const companyId = appUser?.impersonatedCompanyId || appUser?.companyId;
  const [ncfBVigente, setNcfBVigente] = useState(true);
  useEffect(() => {
    if (!isOpen || ecfActiva || !companyProfile?.ncfEnabled || !companyId) return;
    let cancelado = false;
    supabase.rpc('ncf_b_vigente', { p_company: companyId }).then(({ data, error }) => {
      if (!cancelado) setNcfBVigente(error ? true : data !== false);
    });
    return () => { cancelado = true; };
  }, [isOpen, ecfActiva, companyProfile?.ncfEnabled, companyId]);
  // Sin formalización ni emisión activa la base devuelve NULL igual: no tiene
  // sentido ofrecer el comprobante en el cobro.
  const ncfEmitible = ecfActiva || (!!companyProfile?.ncfEnabled && ncfBVigente);
  // Solo se ofrecen los tipos que tienen secuencia utilizable: ofrecer uno sin
  // rango autorizado sería mandar al cajero a un error al confirmar. Con e-CF
  // cuentan las secuencias E; sin él, las B.
  const { tiposDisponibles, hayCompras } = useNcfAvailability(ncfEmitible && isOpen, ecfActiva);
  const hayComprobantes = (tiposDisponibles?.length ?? 0) > 0;
  // B01/B15/B14 identifican al comprador ante DGII: sin RNC o cédula válida la
  // venta queda fuera del 607 (misma regla que classify607 en dgii-607.ts).
  const ncfNeedsCustomerId = ncfType === 'fiscal' || ncfType === 'gubernamental' || ncfType === 'regimen_especial';
  const customerIdDigits = (activeCart?.selectedCustomer?.rnc ?? '').replace(/\D/g, '');
  const customerIdIsValid = customerIdDigits.length === 9 || customerIdDigits.length === 11;
  // Con e-CF la falta de RNC sí bloquea el cobro: el número ya se habría gastado
  // en un documento que no se puede armar. Con la serie B solo se advierte.
  const ecfSinRncCliente = ecfFaltaRncCliente(ecfActiva, ncfType, customerIdIsValid);

  // ¿La venta sale con comprobante? Con e-CF siempre; con la serie B solo si se pidió.
  const conComprobante = ecfActiva || (ncfEmitible && hayComprobantes && ncfRequested);
  // Régimen especial (E44/B14) va exento de ITBIS: lo que se cobra y se muestra
  // aquí es lo mismo que guarda createSale (misma regla, ventaExentaDeItbis). El total
  // ya incluye la propina legal si el carrito (el pedido o alguna de sus líneas) la lleva.
  const ventaExenta = ventaExentaDeItbis(conComprobante, ncfType);
  const { total, subtotal, itbisAmount, propinaLegal } = calcularCobro(ventaExenta);
  // Un B02 de RD$250,000 o más va en el archivo del 607, y ahí la DGII pide la cédula. Solo se advierte.
  const consumoGrande = conComprobante && !ecfActiva && ncfType === 'consumer' && consumoPideCedula(subtotal);
  // Quién entrega los artículos: su cédula sale de la ficha al día, no de la copia del carrito.
  const quienEntrega = clienteVigente(customers, activeCart?.selectedCustomer);
  const documento = documentoDeEntrega(quienEntrega?.rnc);
  const formalizada = !!companyProfile?.isFormalized;
  const reglaDeCompra = useReglaDeCompra(puedeRecibir && isOpen);
  const { situacion, consultar: consultarDgii } = useSituacionDgii(documento, isOpen && formalizada && escritos.length > 0);
  // Lo que se le reconoce por cada uno: lo acordado, menos el ITBIS y el ISR que la empresa descuente.
  // La base hace la misma cuenta y rechaza la venta si no coincide.
  const recibidos = aplicarRegla(escritos, {
    regla: reglaDeCompra.regla, isr: reglaDeCompra.retieneIsr ? reglaDeCompra.isrRecibido : 'no_retener', situacion,
    tiposExentos: new Set(tiposDeRecibido.filter((t) => t.itbisExempt).map((t) => t.id)),
    tiposVehiculo: new Set(tiposDeRecibido.filter((t) => t.isVehicle).map((t) => t.id)),
  });
  const calculandoRecibidos = recibidos.length > 0 && !!documento && (situacion === 'consultando' || reglaDeCompra.loading);
  // Sin saber qué hace la empresa con el ITBIS y el ISR no se cobra: el monto saldría de una suposición.
  const reglaSinLeer = recibidos.length > 0 && reglaDeCompra.sinLeer;
  // Lo que se cobra en dinero (o a plazos) después de los artículos recibidos; sin ellos es `total`.
  const recibido = totalRecibido(recibidos);
  const porCobrar = aCobrar(total, recibidos);
  // El artículo cubre el total: no se pide método, ni referencia, ni caja abierta.
  const cubreTodo = recibidos.length > 0 && porCobrar === 0;
  // El total que reinicia el diálogo al cambiar. En un pedido con propina es el de la
  // venta sin exención: elegir régimen especial a mano cambia lo que se cobra, pero no
  // puede borrar lo que el cajero ya eligió (el tipo, el pago). Sin propina es `total`.
  const conPropina = !!activeCart?.propinaLegal
    || !!activeCart?.items.some((item) => item.propina && item.propina !== 'no');
  const totalDelReinicio = conPropina ? calcularCobro(false).total : total;
  // Con e-CF la DGII acepta 2 decimales en la cantidad: con 2.375 lb el
  // documento no sale y el e-NCF se pierde. Se frena el cobro y se ofrece redondear.
  const lineasConDecimalesDeMas = ecfActiva
    ? (activeCart?.items ?? []).filter((item) => cantidadExcedeDecimalesEcf(item.quantity))
    : [];
  // Un plato con receta o un ingrediente no lleva el tope viejo de existencias (la venta
  // nunca se cae por ingredientes): redondear su línea no la frena por ellas.
  const recetasDelPos = useRecetasDelPos();
  const redondearCantidades = () => {
    for (const item of lineasConDecimalesDeMas) {
      updateQuantity(item.cartItemId, redondearCantidadEcf(item.quantity),
        vaPorRecetas(item.product.id, recetasDelPos) ? { comparada: true } : undefined);
    }
  };

  // "RNC del comprador": el cliente con ese documento pasa al carrito, marcado
  // por su id. Cambiar el cliente reinicia el diálogo (el efecto de abajo); con
  // la marca solo se actualiza el monto (reinicioAlCambiarCliente). Si el
  // diálogo se cerró mientras se creaba el cliente, no se marca: la próxima
  // apertura reinicia todo. `abierto` es un ref porque "Usar" llama a esta
  // función después de esperar a la base, con el valor de cuando se tocó.
  const marcaComprador = useRef<string | null>(null);
  const abierto = useRef(isOpen);
  abierto.current = isOpen;
  const usarComprador = (cliente: Customer) => {
    if (abierto.current) marcaComprador.current = cliente.id;
    setSelectedCustomer(cliente);
  };


  // Los artículos son de quien los entrega: con otro cliente, o al cerrar, se vacían.
  const clienteDeLaCedula = useRef<string | null>(null);
  useEffect(() => {
    const vaciar = debeVaciarRecibidos({
      abierto: isOpen, clienteNuevo: activeCart?.selectedCustomer?.id, clienteDeLaCedula: clienteDeLaCedula.current,
    });
    clienteDeLaCedula.current = null;
    if (!vaciar) return;
    setEscritos([]);
    setRecibirAbierto(false);
  }, [isOpen, activeCart?.selectedCustomer?.id]);
  // La cédula de quien entrega: se guardó en el cliente del carrito, o es de otro que ya la tenía.
  const usarClienteDeLaCedula = (cliente: Customer) => {
    if (cliente.id === activeCart?.selectedCustomer?.id) { setSelectedCustomer(cliente); return; }
    if (abierto.current) clienteDeLaCedula.current = cliente.id;
    usarComprador(cliente);
  };

  useEffect(() => {
    const reinicio = reinicioAlCambiarCliente(isOpen, marcaComprador.current, activeCart?.selectedCustomer?.id);
    if (reinicio !== 'completo') marcaComprador.current = null;
    if (reinicio === 'solo_monto') {
      // Se conserva lo que el cajero ya eligió (pago, comprobante y tipo); el
      // monto sigue al total, que cambia si el cliente tiene descuento.
      setAmountPaid(porCobrar);
      return;
    }
    if (reinicio === 'completo') {
      setPaymentMethod(cashBlocked ? 'card' : 'cash');
      setAmountPaid(porCobrar);
      setPaymentReference('');
      setDownPaymentMethod(cashBlocked ? 'card' : 'cash');
      setDownPaymentReference('');
      setSaleNotes('');
      // Cada venta arranca a nombre de quien cobra.
      setSellerId(undefined);
      // Los datos del cliente se piden venta por venta (las que van con chofer).
      setIncluirDatosCliente(false);
      // Cada venta arranca sin comprobante: se pide a propósito, no por inercia.
      setNcfRequested(false);
      setNcfType(activeCart?.selectedCustomer?.ncfType ?? 'consumer');
    }
  }, [isOpen, totalDelReinicio, cashBlocked, activeCart?.selectedCustomer?.ncfType, activeCart?.selectedCustomer?.id]);

  // El tipo por defecto es el del cliente, pero solo si hay secuencia para él;
  // si no, el primero que sí se pueda emitir.
  useEffect(() => {
    if (!tiposDisponibles || tiposDisponibles.length === 0) return;
    setNcfType((actual) => {
      if (tiposDisponibles.includes(actual)) return actual;
      const delCliente = activeCart?.selectedCustomer?.ncfType;
      if (delCliente && tiposDisponibles.includes(delCliente)) return delCliente;
      return tiposDisponibles[0];
    });
  }, [tiposDisponibles, activeCart?.selectedCustomer?.ncfType]);

  useEffect(() => {
    if (paymentMethod === 'cash') {
      const paid = Number(amountPaid);
      if (paid >= porCobrar) {
        setChange(paid - porCobrar);
      } else {
        setChange(0);
      }
      setPaymentReference('');
    } else if (paymentMethod === 'credit') {
        setAmountPaid(0); // Default advance is 0 for credit
        setChange(0);
    } else { // card or transfer
      setAmountPaid(porCobrar);
      setChange(0);
    }
  }, [totalDelReinicio, paymentMethod]);

  // Pedido con propina: el monto sigue al total cuando solo cambió la exención. Va
  // después de los dos efectos de arriba y parte del valor que ellos dejaron (por eso
  // la función), así que un reinicio completo en el mismo cambio manda.
  // Lo mismo al recibir o quitar un artículo: cambia lo que falta por cobrar, no el total.
  const cobroAnterior = useRef({ porCobrar, recibido });
  useEffect(() => {
    const anterior = cobroAnterior.current;
    cobroAnterior.current = { porCobrar, recibido };
    if (conPropina || anterior.recibido !== recibido) {
      setAmountPaid((monto) => montoAlCambiarTotal(paymentMethod, monto, anterior.porCobrar, porCobrar));
    }
  }, [porCobrar, recibido]);

  useEffect(() => {
    if (paymentMethod === 'cash') {
       const paid = Number(amountPaid);
        if (paid >= porCobrar) {
            setChange(paid - porCobrar);
        } else {
            setChange(0);
        }
    }
  }, [amountPaid, porCobrar, paymentMethod])
  
  const handleAmountChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value;
    const decimalRegex = /^\d*(\.\d{0,2})?$/;
    
    if (decimalRegex.test(value) && value.length <= 9) {
      setAmountPaid(value);
    }
  };

  // downPaymentOverride: el inicial del financiamiento llega como parámetro y
  // no vía estado (setAmountPaid + llamada síncrona leería el valor anterior).
  const handleConfirmSale = async (
    financingDetails?: FinancingDetails,
    downPaymentOverride?: number,
    downPaymentMethodOverride?: 'cash' | 'card' | 'transfer',
    downPaymentReferenceOverride?: string,
  ) => {
    if (!activeCart || !appUser) return;
    // Motopréstamos: se avisa aquí, antes de la base, con algo que se entienda.
    const sinChasis = activeCart.items.find((i) => i.product.isVehicle && !i.vehicleId);
    if (sinChasis) {
      toast({ title: 'Falta el chasis', description: `Elige el chasis de «${sinChasis.product.name}»: quítalo del carrito y vuelve a agregarlo.`, variant: 'destructive' });
      return;
    }
    if (activeCart.items.some((i) => i.vehicleId) && !isUuid(activeCart.selectedCustomer?.id)) {
      toast({ title: 'Falta el cliente', description: 'Para vender un vehículo elige el cliente.', variant: 'destructive' });
      return;
    }
    // Sin esto, dos toques = dos ventas insertadas y el cliente facturado dos
    // veces. La venta ya salió de aquí; deshacerla es un trabajo manual.
    if (ventaEnCurso.current) return;
    ventaEnCurso.current = true;
    setGuardandoVenta(true);

    const finalPaymentMethod = financingDetails ? 'financing' : cubreTodo ? 'cash' : paymentMethod;
    const effectiveDownPaymentMethod = downPaymentMethodOverride ?? downPaymentMethod;
    
    // Construct final references with bank prefix if transfer method is selected
    const finalPaymentReference = paymentMethod === 'transfer' && paymentReference.trim()
      ? `${selectedBank} - Ref: ${paymentReference.trim()}`
      : paymentReference.trim();

    const rawDownPaymentRef = downPaymentReferenceOverride ?? downPaymentReference;
    const finalDownPaymentReference = effectiveDownPaymentMethod === 'transfer' && rawDownPaymentRef.trim()
      ? `${selectedDownPaymentBank} - Ref: ${rawDownPaymentRef.trim()}`
      : rawDownPaymentRef.trim();

    try {
      // Dentro del try: createSale rechaza un cobro bloqueado (bloqueoDelCobro) y el
      // candado de arriba tiene que soltarse.
      const errorRecibidos = errorDeRecibidos(recibidos, total, activeCart.selectedCustomer?.id, documento);
      if (errorRecibidos) throw new Error(errorRecibidos);
      const sale = createSale({
        paymentMethod: finalPaymentMethod,
        branchId: appUser.branch,
        amountPaid: cubreTodo ? 0 : downPaymentOverride !== undefined ? downPaymentOverride : Number(amountPaid),
        tradeIns: recibidos,
        paymentReference: cubreTodo ? undefined : finalPaymentReference || undefined,
        downPaymentMethod: effectiveDownPaymentMethod,
        downPaymentReference: finalDownPaymentReference || undefined,
        financingDetails,
        notes: saleNotes,
        userName: appUser.name,
        userEmail: appUser.email,
        // Con e-CF siempre va el tipo, aunque la lista de secuencias no haya cargado
        // o venga vacía: si no hay con qué emitirlo, el servidor lo dice con claridad.
        ncfRequested: conComprobante,
        ncfType: conComprobante ? ncfType : undefined,
        sellerId: comisionesActivas && sellerId && sellerId !== appUser.id ? sellerId : undefined,
      });

      // Guardar primero en la base; si falla, el carrito queda intacto.
      // Los triggers de la base validan el límite de crédito, generan las
      // cuotas y actualizan el balance del cliente en la misma transacción.
      const savedSale = await addSaleToContext(sale);
      void subirFotosDeRecibidos(savedSale.id, recibidos);

      // «Cobrar y entregar»: con la venta grabada la orden ya está pagada y se
      // entrega (o se termina). Si falla, la venta queda igual y se avisa.
      const entrega = activeCart?.serviceId && activeCart.entrega?.activa ? activeCart.entrega : undefined;
      let entregada = false;
      if (entrega && activeCart?.serviceId) {
        const { error: entregaError } = await supabase.rpc('taller_entregar', {
          p_service_id: activeCart.serviceId,
          p_picked_up_by: entrega.terminar ? null : entrega.recoge?.trim() || null,
          p_note: null,
        });
        if (entregaError) {
          toast({
            title: `La venta quedó, pero la orden no se ${entrega.terminar ? 'terminó' : 'entregó'}`,
            description: `${entregaError.message} Hazlo desde Servicios.`,
            variant: 'destructive',
          });
        } else {
          entregada = true;
        }
      }

      // La base descuenta y valida el stock en la misma inserción de cada
      // detalle de venta. Releemos para mostrar el inventario real, incluso
      // si otra caja vendió al mismo tiempo.
      await reloadProducts();

      if (savedSale.paymentStatus === 'credit' || savedSale.paymentStatus === 'in_financing') {
        await reloadCustomers(); // el balance lo escribió el trigger
      }

      // La factura con el cliente como está en la base: el carrito guarda una
      // copia, y la dirección pudo agregarse en Clientes después de elegirlo.
      onSaleComplete(
        { ...savedSale, customer: clienteVigente(customers, savedSale.customer) },
        {
          incluirDatosCliente,
          hotel: activeCart?.hotelStayId ? { stayId: activeCart.hotelStayId, darSalida: !!activeCart.hotelDarSalida }
            : activeCart?.hotelReservationId ? { reservaId: activeCart.hotelReservationId, darSalida: false }
            : undefined,
        },
      );
      completeSale(); // Signal that a sale has been completed, this will clear the active cart
      onOpenChange(false);

      toast({
        title: '¡Venta completada!',
        description: `Venta registrada con éxito${savedSale.ncf ? ` — ${esEcf(savedSale.ncf) ? 'e-NCF' : 'NCF'} ${savedSale.ncf}` : ''}.`
          + (entregada ? ` La orden quedó ${entrega?.terminar ? 'terminada' : 'entregada'}.` : ''),
      });
    } catch (e: any) {
      console.error('Error al registrar la venta:', e);
      // La DGII respondió, o cambiaron la regla, con el cobro abierto: se calcula de nuevo sin
      // perder los artículos.
      if (e?.message?.startsWith(CAMBIO_DE_CALCULO)) {
        void reglaDeCompra.reload();
        void reloadTipos();
        consultarDgii();
        toast({
          title: 'La venta no se registró',
          description: 'Cambió lo que se retiene por el artículo recibido y se está calculando de nuevo. Revisa cuánto falta por cobrar y confirma otra vez.',
          variant: 'destructive',
        });
        return;
      }
      toast({
        title: 'No se pudo registrar la venta',
        description: e?.message ?? 'Error de conexión con el servidor. El carrito no se perdió.',
        variant: 'destructive',
      });
    } finally {
      // También al salir bien: el diálogo se cierra pero el componente sigue
      // montado, así que sin soltar el candado la siguiente venta no entraría.
      ventaEnCurso.current = false;
      setGuardandoVenta(false);
    }
  };

  // Las fotos van después de la venta, sin hacer esperar al cajero. Si una falla, la venta no se toca.
  const subirFotosDeRecibidos = async (saleId: string, items: TradeInDraft[]) => {
    if (!companyId || !items.some((i) => i.photos.length)) return;
    let fallo = false;
    try {
      const ids = await idsDeRecibidos(saleId);
      for (const [n, item] of items.entries()) {
        for (const foto of item.photos) {
          try {
            if (!ids[n]) throw new Error('El artículo no aparece en Recibidos.');
            await subirFotoDeRecibido(companyId, ids[n], foto);
          } catch (e) { fallo = true; console.error('No se subió una foto del artículo recibido:', e); }
        }
      }
    } catch (e) { fallo = true; console.error('No se subieron las fotos del artículo recibido:', e); }
    if (fallo) toast({ title: 'Una foto no se subió', description: 'La venta quedó. Agrega la foto desde Recibidos.', variant: 'destructive' });
  };

  const handleOpenFinancing = () => {
    if (paymentMethod === 'financing') {
      setFinancingOpen(true);
    }
  };

  const handleFinancingComplete = (details: {
    downPayment: number;
    financingDetails: FinancingDetails;
    downPaymentMethod?: 'cash' | 'card' | 'transfer';
    downPaymentReference?: string;
  }) => {
    setFinancingOpen(false); // Close financing dialog first
    // El inicial va como parámetro: setAmountPaid + llamada síncrona guardaría
    // la venta con el amountPaid del render anterior (= total).
    handleConfirmSale(details.financingDetails, details.downPayment, details.downPaymentMethod, details.downPaymentReference);
  };

  // Cliente FRESCO desde el provider: el snapshot del carrito persiste en
  // localStorage y su creditBalance/creditLimit pueden estar desactualizados.
  const freshCustomer = customers.find(c => c.id === activeCart?.selectedCustomer?.id);
  const availableCredit = freshCustomer?.creditLimit != null
    ? Math.max(freshCustomer.creditLimit - freshCustomer.creditBalance, 0)
    : null;

  const isCashPaymentInvalid = !cubreTodo && paymentMethod === 'cash' && (Number(amountPaid) < porCobrar || amountPaid === '');
  const isCashBlocked = !cubreTodo && paymentMethod === 'cash' && cashBlocked;
  const isRefPaymentInvalid = !cubreTodo && (paymentMethod === 'card' || paymentMethod === 'transfer') && !paymentReference.trim();
  const isCreditPaymentInvalid = !cubreTodo && (paymentMethod === 'credit' || paymentMethod === 'financing') && (!activeCart?.selectedCustomer || activeCart?.selectedCustomer.id === '0');
  const isCreditAmountInvalid = !cubreTodo && paymentMethod === 'credit' && (Number(amountPaid) > porCobrar || Number(amountPaid) < 0);
  // Abono inicial de una venta a crédito: si es en efectivo requiere caja abierta,
  // y si es transferencia requiere identificar la transferencia.
  const hasDownPayment = !cubreTodo && paymentMethod === 'credit' && Number(amountPaid) > 0;
  const isDownPaymentCashBlocked = hasDownPayment && downPaymentMethod === 'cash' && cashBlocked;
  const isDownPaymentRefInvalid = hasDownPayment && downPaymentMethod === 'transfer' && !downPaymentReference.trim();
  // Aviso temprano de límite (el rechazo definitivo lo hace el trigger en la base).
  const isOverCreditLimit = !cubreTodo && paymentMethod === 'credit' && availableCredit !== null
    && (porCobrar - Number(amountPaid || 0)) > availableCredit;

  const errorDeLosRecibidos = errorDeRecibidos(recibidos, total, activeCart?.selectedCustomer?.id, documento)
    ?? (!cubreTodo && paymentMethod === 'credit' ? errorDePlazo(recibidos, total, Number(amountPaid) || 0) : null);

  const confirmButtonAction = () => {
    if (errorDeLosRecibidos || calculandoRecibidos || reglaSinLeer) return;
    if (ecfSinRncCliente || lineasConDecimalesDeMas.length > 0) return;
    if (paymentMethod === 'financing' && !cubreTodo) {
      handleOpenFinancing();
    } else {
      handleConfirmSale();
    }
  }


  if (!isOpen || !activeCart) return null;

  return (
    <>
    {/* Mientras se guarda no se cierra ni con Escape ni tocando fuera: la venta
        ya va camino de la base y cerrar aquí deja al cajero sin la factura. */}
    <Dialog open={isOpen && !isFinancingOpen && !recibirAbierto} onOpenChange={(abierto) => { if (!guardandoVenta) onOpenChange(abierto); }}>
      <DialogContent className="sm:max-w-4xl grid grid-rows-[auto_1fr_auto] h-full max-h-[95vh]">
        <DialogHeader>
          <DialogTitle>Confirmar Venta</DialogTitle>
          <DialogDescription>
            {recibidos.length > 0 ? 'A cobrar: ' : 'Total a Pagar: '}<span className="font-bold text-lg">{formatCurrency(porCobrar)}</span>
          </DialogDescription>
        </DialogHeader>

        {/* En el teléfono se desplaza todo junto: sin auto-rows-max, el pago quedaba en una rendija. */}
        <div className="grid md:grid-cols-2 gap-8 md:overflow-hidden overflow-y-auto py-4 max-md:auto-rows-max">
            <ScrollArea className='pr-4 -mr-4'>
            <div className="flex flex-col gap-6">
                {puedeRecibir && (
                  <div className="space-y-2 rounded-lg border p-3">
                    <p className="text-sm font-medium">Artículo como parte de pago</p>
                    {recibidos.map((item, i) => (
                      <div key={i} className="flex items-center justify-between gap-2 text-sm">
                        <span className="min-w-0 break-words">
                          {item.name}
                          {item.identifier && <span className="text-muted-foreground"> · {item.identifier}</span>}
                          <DescuentoDeRecibido item={item} />
                        </span>
                        <span className="flex shrink-0 items-center gap-1">
                          −{formatCurrency(item.value)}
                          <Button type="button" variant="ghost" size="sm" className="h-7 px-2" disabled={guardandoVenta}
                            onClick={() => setEscritos((x) => x.filter((_, j) => j !== i))}>Quitar</Button>
                        </span>
                      </div>
                    ))}
                    <Button type="button" variant="outline" size="sm" onClick={() => setRecibirAbierto(true)}
                      disabled={guardandoVenta || !isUuid(activeCart.selectedCustomer?.id)}>
                      Recibir artículo
                    </Button>
                    {!isUuid(activeCart.selectedCustomer?.id) && (
                      <p className="text-xs text-muted-foreground">Elige el cliente para recibir un artículo.</p>
                    )}
                    {recibidos.length > 0 && quienEntrega && isUuid(quienEntrega.id) && (
                      <CedulaDeQuienEntrega
                        key={quienEntrega.id}
                        cliente={quienEntrega} formalizada={formalizada} situacion={situacion}
                        ecfActiva={ecfActiva} hayNumeros={hayCompras} disabled={guardandoVenta}
                        onReintentar={consultarDgii} onCliente={usarClienteDeLaCedula}
                      />
                    )}
                    {reglaSinLeer && (
                      <p className="text-xs text-red-700 dark:text-red-400" role="alert">
                        No se pudieron leer los ajustes de tu empresa para lo que recibes.{' '}
                        <button type="button" className="underline underline-offset-2" onClick={() => void reglaDeCompra.reload()}>Reintentar</button>
                      </p>
                    )}
                    {errorDeLosRecibidos && errorDeLosRecibidos !== FALTA_CEDULA && (
                      <p className="text-xs text-red-700 dark:text-red-400" role="alert">{errorDeLosRecibidos}</p>
                    )}
                    {cubreTodo && !errorDeLosRecibidos && (
                      <p className="text-xs text-muted-foreground">El artículo cubre el total: no hay nada más que cobrar.</p>
                    )}
                  </div>
                )}
                {!cubreTodo && (<>
                <div>
                  <h3 className="mb-4 text-lg font-semibold">Método de Pago</h3>
                  <RadioGroup
                  value={paymentMethod}
                  onValueChange={(value: any) => setPaymentMethod(value)}
                  className="grid grid-cols-2 sm:grid-cols-3 gap-2"
                  >
                  <div>
                      <RadioGroupItem value="cash" id="cash" className="peer sr-only" disabled={cashBlocked} />
                      <Label
                          htmlFor="cash"
                          className="flex flex-col items-center justify-between rounded-md border-2 border-muted bg-popover p-4 hover:bg-accent hover:text-accent-foreground peer-data-[state=checked]:border-green-600 peer-data-[state=checked]:bg-green-100/30 peer-disabled:opacity-50 peer-disabled:cursor-not-allowed"
                      >
                      Efectivo
                      </Label>
                  </div>
                  <div>
                      <RadioGroupItem value="card" id="card" className="peer sr-only" />
                      <Label 
                          htmlFor="card" 
                          className="flex flex-col items-center justify-between rounded-md border-2 border-muted bg-popover p-4 hover:bg-accent hover:text-accent-foreground peer-data-[state=checked]:border-blue-600 peer-data-[state=checked]:bg-blue-100/30"
                      >
                      Tarjeta
                      </Label>
                  </div>
                  <div>
                      <RadioGroupItem value="transfer" id="transfer" className="peer sr-only" />
                      <Label 
                          htmlFor="transfer" 
                          className="flex flex-col items-center justify-between rounded-md border-2 border-muted bg-popover p-4 hover:bg-accent hover:text-accent-foreground peer-data-[state=checked]:border-orange-500 peer-data-[state=checked]:bg-orange-100/30"
                      >
                      Transf.
                      </Label>
                  </div>
                  {creditEnabled && (
                  <div>
                      <RadioGroupItem value="credit" id="credit" className="peer sr-only" disabled={!activeCart.selectedCustomer || activeCart.selectedCustomer.id === '0'} />
                      <Label
                          htmlFor="credit"
                          className="flex flex-col items-center justify-between rounded-md border-2 border-muted bg-popover p-4 hover:bg-accent hover:text-accent-foreground peer-data-[state=checked]:border-destructive peer-data-[state=checked]:bg-red-100/30 peer-disabled:opacity-50 peer-disabled:cursor-not-allowed"
                      >
                      Crédito
                      </Label>
                  </div>
                  )}
                  {financingEnabled && (
                  <div>
                      <RadioGroupItem value="financing" id="financing" className="peer sr-only" disabled={!activeCart.selectedCustomer || activeCart.selectedCustomer.id === '0'} />
                      <Label
                          htmlFor="financing"
                          className="flex flex-col items-center justify-between rounded-md border-2 border-muted bg-popover p-4 hover:bg-accent hover:text-accent-foreground peer-data-[state=checked]:border-purple-600 peer-data-[state=checked]:bg-purple-100/30 peer-disabled:opacity-50 peer-disabled:cursor-not-allowed"
                      >
                      Financiar
                      </Label>
                  </div>
                  )}
                  </RadioGroup>
                  {isCreditPaymentInvalid && (
                      <p className="text-xs text-destructive mt-2">Debe seleccionar un cliente para vender a crédito o financiar.</p>
                  )}
                  {cashBlocked && (
                      <p className="text-xs text-amber-600 dark:text-amber-400 mt-2">
                        No hay una caja abierta en esta sucursal.{' '}
                        <Link href="/caja" className="underline font-medium">Abre caja</Link>{' '}
                        para poder cobrar en efectivo.
                      </p>
                  )}
                </div>

                 {paymentMethod === 'cash' && (
                    <div className="space-y-4">
                        <div className="space-y-2">
                        <Label htmlFor="amount-paid">Monto Pagado</Label>
                        <Input
                            id="amount-paid"
                            type="text"
                            inputMode="decimal"
                            placeholder="0.00"
                            value={amountPaid}
                            onChange={handleAmountChange}
                            onFocus={(e) => e.target.select()}
                        />
                        </div>
                        {Number(amountPaid) > 0 && change >= 0 && (
                        <div className="text-lg font-bold flex justify-between items-center text-primary bg-primary/10 p-3 rounded-md">
                            <span>Devolución:</span>
                            <span>{formatCurrency(change)}</span>
                        </div>
                        )}
                    </div>
                    )}

                {paymentMethod === 'card' && (
                    <div className="space-y-2">
                    <Label htmlFor="payment-reference">Referencia de Tarjeta</Label>
                    <Input
                        id="payment-reference"
                        type="text"
                        placeholder="Introducir número de referencia"
                        value={paymentReference}
                        onChange={(e) => setPaymentReference(e.target.value)}
                    />
                    </div>
                )}

                {paymentMethod === 'transfer' && (
                  <div className="space-y-4">
                    <div className="space-y-2">
                      <Label htmlFor="bank">Banco</Label>
                      <Select value={selectedBank} onValueChange={setSelectedBank}>
                        <SelectTrigger id="bank"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="Banreservas">Banreservas</SelectItem>
                          <SelectItem value="Banco Popular">Banco Popular</SelectItem>
                          <SelectItem value="BHD">BHD</SelectItem>
                          <SelectItem value="Scotiabank">Scotiabank</SelectItem>
                          <SelectItem value="APAP">Asociación Popular (APAP)</SelectItem>
                          <SelectItem value="Banco Santa Cruz">Banco Santa Cruz</SelectItem>
                          <SelectItem value="Banco Promerica">Banco Promerica</SelectItem>
                          <SelectItem value="Otro">Otro / Internacional</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="payment-reference">Referencia de Transferencia</Label>
                      <Input
                          id="payment-reference"
                          type="text"
                          placeholder="Introducir número de referencia"
                          value={paymentReference}
                          onChange={(e) => setPaymentReference(e.target.value)}
                      />
                    </div>
                  </div>
                )}

                {paymentMethod === 'credit' && (
                    <div className="space-y-4">
                        <div className="space-y-2">
                        <Label htmlFor="amount-paid-credit">Abono Inicial (Opcional)</Label>
                        <Input
                            id="amount-paid-credit"
                            type="text"
                            inputMode="decimal"
                            placeholder="0.00"
                            value={amountPaid}
                            onChange={handleAmountChange}
                            onFocus={(e) => e.target.select()}
                        />
                        </div>
                        <div className="text-lg font-bold flex justify-between items-center text-destructive bg-destructive/10 p-3 rounded-md">
                            <span>Balance Pendiente:</span>
                            <span>{formatCurrency(porCobrar - Number(amountPaid))}</span>
                        </div>
                        {isCreditAmountInvalid && (
                            <p className="text-xs text-destructive">El abono no puede ser mayor que el total o negativo.</p>
                        )}
                        {Number(amountPaid) > 0 && (
                            <div className="space-y-2 border-t pt-3">
                                <Label htmlFor="down-payment-method">¿Cómo entró el abono inicial?</Label>
                                <Select value={downPaymentMethod} onValueChange={(v: 'cash' | 'card' | 'transfer') => setDownPaymentMethod(v)}>
                                    <SelectTrigger id="down-payment-method"><SelectValue /></SelectTrigger>
                                    <SelectContent>
                                        <SelectItem value="cash" disabled={cashBlocked}>Efectivo</SelectItem>
                                        <SelectItem value="card">Tarjeta</SelectItem>
                                        <SelectItem value="transfer">Transferencia</SelectItem>
                                    </SelectContent>
                                </Select>
                                {downPaymentMethod === 'transfer' && (
                                    <div className="space-y-2">
                                      <Label htmlFor="down-payment-bank">Banco de Transferencia</Label>
                                      <Select value={selectedDownPaymentBank} onValueChange={setSelectedDownPaymentBank}>
                                        <SelectTrigger id="down-payment-bank"><SelectValue /></SelectTrigger>
                                        <SelectContent>
                                          <SelectItem value="Banreservas">Banreservas</SelectItem>
                                          <SelectItem value="Banco Popular">Banco Popular</SelectItem>
                                          <SelectItem value="BHD">BHD</SelectItem>
                                          <SelectItem value="Scotiabank">Scotiabank</SelectItem>
                                          <SelectItem value="APAP">Asociación Popular (APAP)</SelectItem>
                                          <SelectItem value="Banco Santa Cruz">Banco Santa Cruz</SelectItem>
                                          <SelectItem value="Banco Promerica">Banco Promerica</SelectItem>
                                          <SelectItem value="Otro">Otro / Internacional</SelectItem>
                                        </SelectContent>
                                      </Select>
                                    </div>
                                )}
                                {(downPaymentMethod === 'transfer' || downPaymentMethod === 'card') && (
                                    <div className="space-y-2">
                                      {downPaymentMethod === 'transfer' && <Label htmlFor="down-payment-reference">Referencia</Label>}
                                      <Input
                                          id="down-payment-reference"
                                          placeholder={downPaymentMethod === 'transfer' ? 'No. de transferencia / referencia' : 'No. de aprobación / referencia'}
                                          value={downPaymentReference}
                                          onChange={(e) => setDownPaymentReference(e.target.value)}
                                      />
                                    </div>
                                )}
                                {isDownPaymentCashBlocked && (
                                    <p className="text-xs text-amber-600 dark:text-amber-400">No hay caja abierta: no puedes recibir el abono inicial en efectivo.</p>
                                )}
                                {isDownPaymentRefInvalid && (
                                    <p className="text-xs text-destructive">Indica la referencia de la transferencia.</p>
                                )}
                            </div>
                        )}
                        {isOverCreditLimit && (
                            <p className="text-xs text-destructive">
                                La deuda nueva ({formatCurrency(porCobrar - Number(amountPaid || 0))}) excede el crédito
                                disponible del cliente ({formatCurrency(availableCredit ?? 0)}).
                            </p>
                        )}
                    </div>
                )}

                </>)}
                {ncfEmitible && (
                    <div className="rounded-lg border p-3 space-y-3">
                        {ecfActiva ? (
                            <p className="text-sm font-medium">Comprobante electrónico</p>
                        ) : (
                            <div className="flex items-center justify-between gap-3">
                                <div>
                                    <p className="text-sm font-medium">Comprobante fiscal (NCF)</p>
                                    <p className="text-xs text-muted-foreground">
                                        Actívalo solo si el cliente pide comprobante: cada uno consume un
                                        número autorizado por DGII.
                                    </p>
                                </div>
                                <Switch
                                    checked={ncfRequested}
                                    onCheckedChange={setNcfRequested}
                                    disabled={!hayComprobantes}
                                    aria-label="Emitir comprobante fiscal"
                                />
                            </div>
                        )}

                        {tiposDisponibles !== null && !hayComprobantes && (
                            <p className="text-xs text-destructive">
                                No hay secuencias con números disponibles. Un administrador debe
                                registrar el rango autorizado por DGII en Perfil de Empresa →
                                Facturación Fiscal.
                            </p>
                        )}

                        {ncfPedido && hayComprobantes && (
                            <div className="space-y-2">
                                <Label htmlFor="ncf-type" className="text-xs">Tipo de comprobante</Label>
                                <Select value={ncfType} onValueChange={(v: NcfType) => setNcfType(v)}>
                                    <SelectTrigger id="ncf-type"><SelectValue /></SelectTrigger>
                                    <SelectContent>
                                        {(tiposDisponibles ?? []).map((t) => (
                                            <SelectItem key={t} value={t}>{NCF_TIPO_LABEL[t]}</SelectItem>
                                        ))}
                                    </SelectContent>
                                </Select>
                                {(ncfNeedsCustomerId || consumoGrande) && !customerIdIsValid && (
                                    <>
                                        <p className="text-xs text-destructive">
                                            {consumoGrande
                                                ? 'En una factura de consumo de RD$250,000 o más sin ITBIS, la DGII pide la cédula (11 dígitos) o el RNC (9) del cliente.'
                                                : 'Este tipo exige RNC (9 dígitos) o cédula (11) del cliente.'}{' '}
                                            {ecfActiva
                                                ? 'Escríbelo abajo, o elige otro tipo.'
                                                : 'Sin eso el comprobante se emite, pero la venta no se podrá reportar en el 607.'}
                                        </p>
                                        <RncDelComprador
                                            ncfType={ncfType}
                                            clienteCarrito={
                                                // El consumidor final no es un cliente guardado: con él se crea uno.
                                                isUuid(activeCart?.selectedCustomer?.id) ? activeCart?.selectedCustomer : undefined
                                            }
                                            onClienteListo={usarComprador}
                                        />
                                    </>
                                )}
                            </div>
                        )}

                        {/* Sin secuencias E (o mientras cargan) el selector no sale, pero
                            el tipo del cliente sigue valiendo: que el botón no se quede
                            deshabilitado sin decir por qué. */}
                        {ecfSinRncCliente && !hayComprobantes && (
                            <p className="text-xs text-destructive">
                                Este tipo exige RNC (9 dígitos) o cédula (11) del cliente.
                            </p>
                        )}

                        {ventaExenta && (
                            <p className="text-xs text-muted-foreground">
                                Régimen especial: la venta va exenta de ITBIS.
                            </p>
                        )}
                    </div>
                )}

                {lineasConDecimalesDeMas.length > 0 && (
                    <div className="rounded-lg border border-destructive/50 bg-destructive/5 p-3 space-y-2">
                        <p className="text-xs text-destructive">
                            La factura electrónica acepta cantidades con 2 decimales como máximo:{' '}
                            {lineasConDecimalesDeMas
                                .map((item) => `${item.product.name} (${formatLineQty(item)})`)
                                .join(', ')}
                            .
                        </p>
                        <Button type="button" variant="outline" size="sm" onClick={redondearCantidades}>
                            Redondear a 2 decimales
                        </Button>
                    </div>
                )}

                <IncluirDatosCliente
                    customer={clienteVigente(customers, activeCart?.selectedCustomer)}
                    checked={incluirDatosCliente}
                    onCheckedChange={setIncluirDatosCliente}
                />

                {comisionesActivas && appUser && (
                    <SelectorVendedor
                        vendedores={vendedores}
                        value={sellerId ?? appUser.id}
                        onChange={setSellerId}
                        yo={{ id: appUser.id, name: appUser.name }}
                    />
                )}

                <div>
                    <Label htmlFor="sale-notes">Notas de la Venta (Opcional)</Label>
                    <Textarea 
                        id="sale-notes"
                        placeholder="Ej: Número de serie, instrucciones especiales, etc."
                        value={saleNotes}
                        onChange={(e) => setSaleNotes(e.target.value)}
                        className='mt-2'
                    />
                </div>
            </div>
            </ScrollArea>

            <div className="flex flex-col border rounded-lg p-4">
                <h3 className="text-lg font-semibold mb-4 text-center">Resumen del Pedido</h3>
                <ScrollArea className="h-48 pr-4 -mr-4">
                    <div className="space-y-4">
                    {activeCart.items.map((item) => {
                        const unitPrice = getEffectiveUnitPrice(item, activeCart.selectedCustomer);
                        const hasDiscount = unitPrice < item.product.price;
                        const isWholesale = item.product.wholesalePrice === unitPrice;
                        return (
                          <div key={item.cartItemId} className="grid grid-cols-[1fr_auto] gap-x-4 items-center">
                              <div>
                                  <p className="font-medium text-sm">{item.product.name}</p>
                                  <div className="flex items-center gap-2 mt-0.5">
                                      <span className="text-xs text-muted-foreground">
                                          {formatLineQty(item)} x {formatCurrency(unitPrice)}
                                      </span>
                                      {hasDiscount && (
                                          <span className="text-[10px] bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400 px-1.5 py-0.5 rounded font-medium animate-pulse">
                                              {isWholesale ? 'Por Mayor' : 'Descuento'}
                                          </span>
                                      )}
                                  </div>
                              </div>
                              <p className="font-medium text-right">{formatCurrency(unitPrice * item.quantity)}</p>
                          </div>
                        );
                    })}
                    </div>
                </ScrollArea>
                <Separator className="my-4" />
                <div className="space-y-1 text-sm">
                    <div className="flex justify-between">
                        <span className="text-muted-foreground">Subtotal</span>
                        <span>{formatCurrency(subtotal)}</span>
                    </div>
                     {totalDiscount > 0 && (
                        <div className="flex justify-between text-green-600 font-medium">
                            <span>Descuento Total</span>
                            <span>-{formatCurrency(totalDiscount)}</span>
                        </div>
                    )}
                    <div className="flex justify-between">
                        <span className="text-muted-foreground">
                          {ventaExenta
                            ? 'ITBIS (exento)'
                            : itbisIncluded ? `ITBIS incluido (${ITBIS_RATE * 100}%)` : `ITBIS (${ITBIS_RATE * 100}%)`}
                        </span>
                        <span>{formatCurrency(itbisAmount)}</span>
                    </div>
                    {propinaLegal > 0 && (
                        <div className="flex justify-between">
                            <span className="text-muted-foreground">Propina legal (10 %)</span>
                            <span>{formatCurrency(propinaLegal)}</span>
                        </div>
                    )}
                    <Separator className="my-2" />
                    <div className="flex justify-between font-bold text-lg">
                        <span>Total</span>
                        <span>{formatCurrency(total)}</span>
                    </div>
                    {recibidos.length > 0 && (
                      <>
                        <div className="flex justify-between">
                            <span className="text-muted-foreground">Artículos recibidos</span>
                            <span>−{formatCurrency(recibido)}</span>
                        </div>
                        <div className="flex justify-between font-bold text-lg">
                            <span>A cobrar</span>
                            <span>{formatCurrency(porCobrar)}</span>
                        </div>
                      </>
                    )}
                    {bloqueoDelCobro && (
                        <p className="text-xs text-destructive">{bloqueoDelCobro}</p>
                    )}
                </div>
            </div>
        </div>
        
        <DialogFooter>
          <Button type="button" variant="secondary" onClick={() => onOpenChange(false)} disabled={guardandoVenta}>
            Cancelar
          </Button>
          <Button type="button" onClick={confirmButtonAction} disabled={guardandoVenta || !!bloqueoDelCobro || !!errorDeLosRecibidos || calculandoRecibidos || reglaSinLeer || isCashPaymentInvalid || isCashBlocked || isRefPaymentInvalid || isCreditPaymentInvalid || isCreditAmountInvalid || isOverCreditLimit || isDownPaymentCashBlocked || isDownPaymentRefInvalid || ecfSinRncCliente || lineasConDecimalesDeMas.length > 0}>
            {guardandoVenta ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                Registrando venta...
              </>
            ) : paymentMethod === 'financing' && !cubreTodo ? 'Configurar Plan' : 'Confirmar'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    
    <FinancingDialog
        isOpen={isFinancingOpen}
        onOpenChange={setFinancingOpen}
        totalAmount={total}
        recibido={recibido}
        availableCredit={availableCredit}
        onFinancingComplete={handleFinancingComplete}
    />
    {puedeRecibir && (
      <RecibirArticuloDialog
        open={recibirAbierto}
        onOpenChange={setRecibirAbierto}
        tipos={tiposDeRecibido}
        onRecibir={(item) => setEscritos((x) => [...x, item])}
      />
    )}
    </>
  );
}
