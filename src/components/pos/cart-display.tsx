'use client';

import { useState } from 'react';
import { useCart, getEffectiveUnitPrice } from '@/context/cart-provider';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardFooter } from '@/components/ui/card';
import { Separator } from '@/components/ui/separator';
import { formatCurrency } from '@/lib/utils';
import { ProductImage } from '@/components/products/product-image';
import { MinusCircle, PlusCircle, ShoppingCart, Trash2, UserSearch, X, Plus, FileText } from 'lucide-react';
import { CheckoutDialog, type OpcionesDelRecibo } from './checkout-dialog';
import { CreateQuoteDialog } from './create-quote-dialog';
import { useModules } from '@/context/modules-provider';
import type { Sale, Customer } from '@/lib/types';
import { ReceiptDialog } from './receipt-dialog';
import { CustomerSearchDialog } from './customer-search-dialog';
import { CouponSelectorDialog } from './coupon-selector-dialog';
import { Ticket } from 'lucide-react';
import { Badge } from '../ui/badge';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ScrollArea } from '@/components/ui/scroll-area';
import { PriceEditor } from './price-editor';
import { QuantityInput } from './quantity-input';
import { formatQuantity, getUnit, roundQty } from '@/lib/units';
import { baseQtyInCart, presentationLabel } from '@/lib/presentations';
import { vaPorRecetas, type RecetasDelCarrito } from '@/lib/recetas';
import { useCambiarCantidad, useRecetasDelPos } from './vender-igual-carrito';
import type { CartItem } from '@/lib/types';
import { cn } from '@/lib/utils';
import { useIsMobile } from '@/hooks/use-mobile';
import { TooltipProvider, Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip';
import { Skeleton } from '../ui/skeleton';
import { caseNumber } from '@/lib/taller';

// "c/u" solo tiene sentido cuando se vende por pieza; en peso o medida el
// precio es por libra, metro, galón…
const perUnitLabel = (unit?: string | null) => {
  const u = getUnit(unit);
  return u.code === 'und' ? 'c/u' : `/ ${u.short}`;
};

// Con presentación el precio es por paquete/caja: "/ Paquete", no "/ und".
const priceSuffix = (item: CartItem) =>
  item.presentation ? `/ ${item.presentation.name}` : perUnitLabel(item.product.unit);

// Lo que se pide del producto en unidades base, sumando todas sus líneas (2 paquetes
// + 7 sueltas) contra el stock, que también está en unidades base.
// Una pieza de un caso del taller ya salió del inventario: no se compara. Un plato con
// receta o un ingrediente (según las recetas) tampoco: la venta no se cae por ellos y
// ya se preguntó al ponerlos; ni una línea aceptada con «Vender igual». Ni lo de la cuenta
// de una estadía: el huésped ya se lo llevó, y la base lo baja aunque quede en negativo.
const exceedsStock = (item: CartItem, items: CartItem[], recetas: RecetasDelCarrito) =>
  !item.serviceItemId
  && !item.hotelChargeId
  && !item.sinTope
  && !vaPorRecetas(item.product.id, recetas)
  && item.product.tracksStock && roundQty(baseQtyInCart(item.product.id, items)) > item.product.stock;

function CartItemImage({ image, alt }: { image?: string | null, alt: string }) {
    const [imageLoaded, setImageLoaded] = useState(false);
    return (
        <div className="relative h-16 w-16 flex items-center justify-center">
            {!imageLoaded && <Skeleton className="absolute inset-0 h-16 w-16 rounded-md" />}
            <ProductImage
                image={image}
                alt={alt}
                variant="thumb"
                onLoad={() => setImageLoaded(true)}
                className={cn("rounded-md h-16 w-16 transition-opacity duration-300", imageLoaded ? "opacity-100" : "opacity-0")}
            />
        </div>
    );
}

export function CartDisplay() {
  const { 
    carts, 
    activeCartId, 
    setActiveCart, 
    addCart, 
    removeCart, 
    toast, 
    totalLines,
    clearCart,
    subtotal,
    itbisAmount,
    itbisIncluded,
    propinaLegal,
    total,
    totalDiscount,
    setSelectedCustomer,
    setCoupon,
    setEntregaActiva,
    getGenericCustomer
  } = useCart();

  const [isCheckoutOpen, setCheckoutOpen] = useState(false);
  const [isQuoteOpen, setQuoteOpen] = useState(false);
  const [completedSale, setCompletedSale] = useState<Sale | null>(null);
  const [incluirDatosCliente, setIncluirDatosCliente] = useState(false);
  const [volverAHotel, setVolverAHotel] = useState<OpcionesDelRecibo['hotel']>(undefined);
  const [isCustomerSearchOpen, setCustomerSearchOpen] = useState(false);
  const [isCouponSearchOpen, setCouponSearchOpen] = useState(false);
  const isMobile = useIsMobile();
  const { isModuleEnabled } = useModules();

  // ± y la cantidad tecleada: un plato con receta o un ingrediente pregunta al subir.
  const cambiarCantidad = useCambiarCantidad();
  const recetas = useRecetasDelPos();

  const activeCart = carts.find(cart => cart.id === activeCartId);
  const hasStockError = activeCart?.items.some(item => exceedsStock(item, activeCart.items, recetas)) || false;
  
  const handleSaleComplete = (sale: Sale, opciones: OpcionesDelRecibo) => {
    setIncluirDatosCliente(opciones.incluirDatosCliente);
    setVolverAHotel(opciones.hotel);
    setCompletedSale(sale);
  };
  
  const handleRemoveCustomer = () => {
    setSelectedCustomer(getGenericCustomer());
  };

  return (
    <>
      <Card className="flex flex-col h-full overflow-hidden">
        <CardContent className="flex-grow p-4 flex flex-col overflow-hidden">
           <Tabs value={activeCartId} onValueChange={setActiveCart} className="w-full h-full flex flex-col">
              <div className="flex-shrink-0">
                  <div className="flex justify-between items-center gap-2 min-h-[44px]">
                      {toast && <p className="text-sm text-destructive font-medium">{toast}</p>}
                      <div className="flex items-center gap-2 ml-auto">
                          <TooltipProvider>
                              <TabsList className="h-auto p-1 bg-transparent">
                              {carts.map((cart, index) => (
                                  <TabsTrigger
                                      key={cart.id}
                                      value={cart.id}
                                      className="group p-0 h-9 data-[state=active]:bg-primary/20 data-[state=active]:text-primary relative pr-2"
                                      onClick={(e) => e.target instanceof HTMLButtonElement && e.target.getAttribute('role') === 'tab' && setActiveCart(cart.id) }
                                  >
                                      <div className='flex items-center gap-1.5 pl-2'>
                                          <ShoppingCart className="h-5 w-5" />
                                          <Badge className="h-4 w-4 justify-center p-0 text-xs">{index + 1}</Badge>
                                      </div>
                                      {carts.length > 1 && (
                                         <AlertDialog>
                                            <AlertDialogTrigger asChild>
                                                <button
                                                    onClick={(e) => e.stopPropagation()}
                                                    className="absolute -top-1 -right-1 h-4 w-4 rounded-full bg-muted-foreground/50 text-white flex items-center justify-center opacity-0 group-hover:opacity-100 hover:!opacity-100 hover:bg-destructive transition-opacity"
                                                >
                                                    <X className="h-3 w-3" />
                                                </button>
                                            </AlertDialogTrigger>
                                            <AlertDialogContent>
                                                <AlertDialogHeader>
                                                    <AlertDialogTitle>¿Eliminar Carrito #{index + 1}?</AlertDialogTitle>
                                                    <AlertDialogDescription>
                                                        Esta acción no se puede deshacer. Se perderán todos los artículos de este carrito.
                                                    </AlertDialogDescription>
                                                </AlertDialogHeader>
                                                <AlertDialogFooter>
                                                    <AlertDialogCancel>Cancelar</AlertDialogCancel>
                                                    <AlertDialogAction onClick={() => removeCart(cart.id)}>Confirmar</AlertDialogAction>
                                                </AlertDialogFooter>
                                            </AlertDialogContent>
                                        </AlertDialog>
                                      )}
                                  </TabsTrigger>
                              ))}
                              </TabsList>
                              <Tooltip>
                                  <TooltipTrigger asChild>
                                      <div>
                                          <Button size="icon" variant="outline" className="h-9 w-9 shrink-0" onClick={addCart} disabled={totalLines === 0}>
                                              <Plus className="h-4 w-4" />
                                              <span className="sr-only">Añadir nuevo carrito</span>
                                          </Button>
                                      </div>
                                  </TooltipTrigger>
                                  {totalLines === 0 && (
                                      <TooltipContent>
                                          <p>Añade un producto para crear otro carrito.</p>
                                      </TooltipContent>
                                  )}
                              </Tooltip>
                          </TooltipProvider>
                      </div>
                  </div>
              </div>
              <div className="mt-2 flex-grow overflow-y-auto">
                {carts.map(cart => (
                  <TabsContent key={cart.id} value={cart.id} className="m-0 h-full">
                    <div className="flex flex-col h-full">
                      {/* Customer Info */}
                      <div className="mb-4 p-3 border rounded-lg flex-shrink-0">
                        <div className="flex justify-between items-center">
                          <div className='max-w-[80%]'>
                            <p className="text-sm text-muted-foreground">Cliente</p>
                            <div className="flex items-center gap-1">
                              <p className="font-semibold truncate">{cart.selectedCustomer?.name}</p>
                              {cart.selectedCustomer?.id !== '0' && (
                                <button 
                                  onClick={handleRemoveCustomer} 
                                  className="text-muted-foreground hover:text-destructive p-0.5"
                                  title="Quitar cliente"
                                >
                                  <X className="h-3.5 w-3.5" />
                                </button>
                              )}
                            </div>
                          </div>
                          <Button 
                            variant="outline" 
                            size="sm" 
                            onClick={() => setCustomerSearchOpen(true)}
                          >
                            {cart.selectedCustomer?.id !== '0' ? 'Cambiar' : (
                              <>
                                <UserSearch className="h-4 w-4 sm:mr-2" />
                                <span className="hidden sm:inline">Buscar</span>
                              </>
                            )}
                          </Button>
                        </div>
                        {cart.serviceId && (
                          <div className="mt-2 space-y-1 rounded-md bg-primary/10 px-2 py-1 text-xs">
                            <p>
                              Cobrando la orden{' '}
                              <span className="font-semibold">{caseNumber(cart.serviceId)}</span>.
                              Puedes sumar otros artículos.
                            </p>
                            {cart.entrega && (
                              <label className="flex items-center gap-2 font-medium">
                                <input
                                  type="checkbox" checked={cart.entrega.activa}
                                  onChange={(e) => setEntregaActiva(e.target.checked)}
                                />
                                {cart.entrega.terminar ? 'Terminar la orden al cobrar' : 'Entregar al cobrar: se la lleva ahora'}
                              </label>
                            )}
                          </div>
                        )}
                        {cart.selectedCustomer?.id !== '0' && cart.selectedCustomer?.creditBalance > 0 && (
                          <Badge variant="destructive" className="mt-2">
                            Deuda: {formatCurrency(cart.selectedCustomer.creditBalance)}
                          </Badge>
                        )}
                        {/* El % de la ficha del cliente: getEffectiveUnitPrice lo aplica a
                            cada línea sin precio manual. Decirlo evita que el cajero lo
                            rebaje otra vez a mano. */}
                        {cart.selectedCustomer?.id !== '0' && (cart.selectedCustomer?.discountPercentage ?? 0) > 0 && (
                          <Badge variant="secondary" className="mt-2 ml-1 bg-yellow-100 text-yellow-900 hover:bg-yellow-100 dark:bg-yellow-500/20 dark:text-yellow-200">
                            Descuento de cliente: {cart.selectedCustomer.discountPercentage}% aplicado
                          </Badge>
                        )}
                        {isModuleEnabled('loyalty') && cart.selectedCustomer?.id !== '0' && (
                          cart.coupon ? (
                            <div className="mt-2 flex items-start justify-between gap-2 rounded-md bg-primary/10 p-2">
                              <div className="text-xs">
                                <p className="font-mono font-semibold">{cart.coupon.code}</p>
                                <p className="text-muted-foreground">{cart.coupon.rewardDescription}</p>
                              </div>
                              <button
                                onClick={() => setCoupon(undefined)}
                                className="text-muted-foreground hover:text-destructive p-0.5"
                                title="Quitar cupón"
                              >
                                <X className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          ) : (
                            <Button
                              variant="outline"
                              size="sm"
                              className="mt-2 w-full"
                              onClick={() => setCouponSearchOpen(true)}
                            >
                              <Ticket className="h-4 w-4 mr-2" />
                              Cupones disponibles
                            </Button>
                          )
                        )}
                      </div>

                      {/* Cart Items */}
                      <ScrollArea className="pr-2 flex-grow h-full">
                        {cart.items.length === 0 ? (
                          <div className="flex flex-col items-center justify-center text-center text-muted-foreground h-full">
                            <ShoppingCart className="h-12 w-12 mb-4" />
                            <p>Este carrito está vacío</p>
                            <p className="text-xs">Añade productos para empezar.</p>
                          </div>
                        ) : (
                          <div className="space-y-4">
                            {cart.items.map((item) => {
                              const currentPrice = getEffectiveUnitPrice(item, cart.selectedCustomer);
                              const isDiscounted = currentPrice < item.product.price;
                              return (
                                <div key={item.cartItemId} className={cn(
                                  "flex items-center gap-4 p-3 rounded-lg",
                                  isDiscounted && "bg-yellow-100/50"
                                )}>
                                  <div className="hidden sm:block">
                                    <CartItemImage
                                      image={item.product.image}
                                      alt={item.product.name}
                                    />
                                  </div>
                                  <div className="flex-grow space-y-2">
                                    <div className="flex items-center gap-2">
                                      <p className="font-medium text-sm leading-tight">
                                        {item.product.name}
                                        {item.presentation && ` · ${presentationLabel(item.presentation, getUnit(item.product.unit).short)}`}
                                      </p>
                                      {item.isQuick && <Badge variant="secondary">Rápida</Badge>}
                                      {item.serviceItemId && <Badge variant="secondary">{cart.serviceId ? `Orden ${caseNumber(cart.serviceId)}` : 'Orden'}</Badge>}
                                      {item.vehicleId && <Badge variant="secondary">Vehículo</Badge>}
                                      {item.restaurantItemId && <Badge variant="secondary">Pedido</Badge>}
                                      {item.hotelChargeId && <Badge variant="secondary">Hotel</Badge>}
                                    </div>
                                    {item.product.isVehicle && !item.vehicleId && (
                                      <p className="text-xs text-destructive">Falta elegir el chasis: quítalo y vuelve a agregarlo.</p>
                                    )}
                                    {item.vehicleId ? (
                                      <p className="text-xs text-muted-foreground">1 unidad · cada moto va en su propia línea</p>
                                    ) : item.serviceItemId ? (
                                      <p className="text-xs text-muted-foreground">
                                        Cantidad: {formatQuantity(item.quantity, item.product.unit)} · viene del caso
                                      </p>
                                    ) : item.restaurantItemId ? (
                                      <p className="text-xs text-muted-foreground">
                                        Cantidad: {formatQuantity(item.quantity, item.product.unit)} · viene del pedido
                                      </p>
                                    ) : item.hotelChargeId ? (
                                      <p className="text-xs text-muted-foreground">
                                        Cantidad: {formatQuantity(item.quantity, item.product.unit)} · viene de la {cart.hotelReservationId ? 'reserva' : 'estadía'}
                                      </p>
                                    ) : (
                                    <div className="flex items-center gap-1.5">
                                      <Button variant="ghost" size="icon" className="h-6 w-6" onClick={() => cambiarCantidad(item.cartItemId, roundQty(item.quantity - 1))}>
                                        <MinusCircle className="h-4 w-4" />
                                      </Button>
                                      <QuantityInput
                                        value={item.quantity}
                                        // Las presentaciones se cuentan enteras, aunque la unidad base sea medible.
                                        unit={item.presentation ? 'und' : item.product.unit}
                                        onCommit={(qty) => cambiarCantidad(item.cartItemId, qty)}
                                        className="h-7 w-16 px-1 text-sm font-bold"
                                        aria-label={`Cantidad de ${item.product.name}`}
                                      />
                                      {!item.presentation && getUnit(item.product.unit).code !== 'und' && (
                                        <span className="text-xs text-muted-foreground">{getUnit(item.product.unit).short}</span>
                                      )}
                                      <Button variant="ghost" size="icon" className="h-6 w-6" onClick={() => cambiarCantidad(item.cartItemId, roundQty(item.quantity + 1))}>
                                        <PlusCircle className="h-4 w-4" />
                                      </Button>
                                    </div>
                                    )}
                                    <div>
                                      {isDiscounted ? (
                                        <div className="block">
                                          <span className="text-xs text-muted-foreground line-through">{formatCurrency(item.product.price)}</span>
                                          <span className="text-xs font-semibold block">{formatCurrency(currentPrice)} {priceSuffix(item)}</span>
                                        </div>
                                      ) : (
                                        <div className="text-xs font-semibold">{formatCurrency(currentPrice)} {priceSuffix(item)}</div>
                                      )}
                                      <p className="font-semibold text-base mt-1">{formatCurrency(currentPrice * item.quantity)}</p>
                                      {exceedsStock(item, cart.items, recetas) && (
                                        <p className="text-xs text-destructive font-semibold mt-1 animate-pulse">
                                          ⚠️ Stock insuficiente (Disponibles: {formatQuantity(item.product.stock, item.product.unit)})
                                        </p>
                                      )}
                                    </div>
                                  </div>
                                  <div className="flex flex-col items-end">
                                    {!item.precioFijo && <PriceEditor cartItem={item} />}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </ScrollArea>
                    </div>
                  </TabsContent>
                ))}
              </div>
           </Tabs>
        </CardContent>
        
        {activeCart && activeCart.items.length > 0 && (
           <CardFooter className="p-4 flex-shrink-0 border-t flex flex-col items-stretch gap-4">
             <div className="w-full space-y-1 text-sm">
              <div className="flex justify-between">
                <span>Subtotal</span>
                <span>{formatCurrency(subtotal)}</span>
              </div>
              {totalDiscount > 0 && (
                <div className="flex justify-between text-green-600 font-medium">
                    <span>Descuento Total</span>
                    <span>-{formatCurrency(totalDiscount)}</span>
                </div>
              )}
              <div className="flex justify-between">
                <span>{itbisIncluded ? 'ITBIS incluido (18%)' : 'ITBIS (18%)'}</span>
                <span>{formatCurrency(itbisAmount)}</span>
              </div>
              {propinaLegal > 0 && (
                <div className="flex justify-between">
                  <span>Propina legal (10 %)</span>
                  <span>{formatCurrency(propinaLegal)}</span>
                </div>
              )}
              <div className="flex justify-between font-bold text-lg mt-1">
                <span>Total</span>
                <span>{formatCurrency(total)}</span>
              </div>
            </div>
            <div className="flex w-full items-center gap-2">
                <Button className="w-full" size="lg" onClick={() => setCheckoutOpen(true)} disabled={hasStockError}>
                Proceder al Pago
                </Button>
                {/* Lo de una estadía o una reserva no se vende desde una cotización: la base lo rechaza. */}
                {isModuleEnabled('quotes') && !activeCart.hotelStayId && !activeCart.hotelReservationId && (
                  <TooltipProvider>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Button variant="outline" size="icon" className="h-11 w-14" onClick={() => setQuoteOpen(true)}>
                          <FileText className="h-5 w-5" />
                          <span className="sr-only">Guardar Cotización</span>
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent>Guardar como cotización</TooltipContent>
                    </Tooltip>
                  </TooltipProvider>
                )}
                <AlertDialog>
                  <AlertDialogTrigger asChild>
                    <Button variant="destructive" size="icon" className="h-11 w-14">
                        <Trash2 className="h-5 w-5" />
                        <span className="sr-only">Limpiar Carrito</span>
                    </Button>
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>¿Estás seguro?</AlertDialogTitle>
                      <AlertDialogDescription>
                        Esta acción no se puede deshacer. Se eliminarán todos los artículos del carrito actual.
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>Cancelar</AlertDialogCancel>
                      <AlertDialogAction onClick={clearCart}>Confirmar</AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
            </div>
          </CardFooter>
        )}
      </Card>
      
      <CreateQuoteDialog isOpen={isQuoteOpen} onOpenChange={setQuoteOpen} />

      <CheckoutDialog
        isOpen={isCheckoutOpen}
        onOpenChange={setCheckoutOpen}
        onSaleComplete={handleSaleComplete}
      />
      <ReceiptDialog 
        sale={completedSale} 
        isOpen={!!completedSale} 
        onOpenChange={() => setCompletedSale(null)} 
        incluirDatosClienteInicial={incluirDatosCliente}
        volverAHotel={volverAHotel}
      />
      <CustomerSearchDialog
        isOpen={isCustomerSearchOpen}
        onOpenChange={setCustomerSearchOpen}
        onCustomerSelected={(customer: Customer) => {
          setSelectedCustomer(customer);
          setCustomerSearchOpen(false);
        }}
      />
      {activeCart && activeCart.selectedCustomer?.id !== '0' && (
        <CouponSelectorDialog
          isOpen={isCouponSearchOpen}
          onOpenChange={setCouponSearchOpen}
          customerId={activeCart.selectedCustomer.id}
          onCouponSelected={setCoupon}
        />
      )}
    </>
  );
}
