import type { VehicleRecovery, Cobrador, AsignacionDeCartera, VisitaDeCobro, AbonoDeCobrador, EntregaDeCobrador, Vehicle, VehicleEvent, VehicleType, CustomerGuarantor, CustomerReference, MotosSettings, Product, ProductPresentation, LinePresentation, Customer, Branch, Supplier, Expense, Sale, CartItem, CompanyProfile, CreditNote, CreditPayment, FinancingInstallment, FinancingAmendment, PaymentResult, Quote, ProductCategory, ProductLocation, Loan, LoanInstallment, LoanPayment, LoanPaymentResult, Coupon, CajaSession, CajaMovement, CajaCloseResult, SubscriptionPayment, Role, SupplierInvoice, SupplierInvoiceItem, SupplierPayment, SupplierPaymentResult, VoidedNcf, RefinanceQuote, Refinancing, EcfDocumento, NotaCreditoDeVenta, RestaurantSettings, RestaurantZone, RestaurantPlace, RestaurantStation, RestaurantStaff, RestaurantOrder, RestaurantOrderSale, RestaurantOrderItem, KitchenTicket, OptionGroup, ProductOption, RestaurantQrRequest, HotelSettings, HotelRoomType, HotelRoom, HotelRate, HotelGuest, HotelStay, HotelBlock, SaldoDeEstadia, HotelLogEntry } from '@/lib/types';
import { isUuid } from '@/lib/utils';
import { separarNotas, propinaDeLaNota } from '@/lib/devolucion';
import { documentoVigente, sinNombreDelProveedor } from '@/lib/ecf';
import { normalizeUnitCode, DEFAULT_UNIT_CODE } from '@/lib/units';
import { normalizarCamposCliente } from '@/lib/datos-cliente';
import { AVISO_BASE, RECIBO_BASE, plantillaParaGuardar } from '@/lib/cobranza-mensajes';

// ---------- Role ----------
export const rowToRole = (r: any): Role => ({
  id: r.id, name: r.name, description: r.description ?? '',
  key: r.key ?? undefined, isSystem: !!r.is_system,
  permissions: r.permissions ?? {},
});
export const roleToRow = (r: Partial<Role>) => ({
  name: r.name, description: r.description ?? null, permissions: r.permissions ?? {},
});

// ---------- Presentaciones (unidad / paquete / caja) ----------
export const rowToPresentation = (r: any): ProductPresentation => ({
  id: r.id,
  name: r.name,
  units: Number(r.units),
  price: Number(r.price),
  code: r.code ?? undefined,
});

// La presentación que lleva una línea ya guardada (venta, cotización, compra), tal
// como se vendió: `presentation_name` y `units_per` son copia de ese momento y se
// conservan aunque la presentación cambie o se borre (entonces `presentation_id`
// queda nulo y la línea sigue leyéndose con su nombre y sus unidades). Sin nombre,
// la línea es suelta —también las anteriores a la migración, que no traen estas
// columnas—, y `presentation` queda undefined.
const rowToLinePresentation = (r: any): LinePresentation | undefined =>
  r.presentation_name
    ? { id: r.presentation_id ?? undefined, name: r.presentation_name, units: Number(r.units_per) }
    : undefined;

// ---------- Product ----------
// `sold_loose` y `product_presentations` son de la migración de presentaciones: una
// fila que no los trae (sin el embed, o leída antes de migrar) es un producto que
// se vende suelto y no tiene presentaciones.
export const rowToProduct = (r: any): Product => ({
  id: r.id, 
  code: r.code ?? '',
  categoryId: r.category_id ?? undefined,
  name: r.name, 
  description: r.description ?? undefined,
  supplierId: r.supplier_id ?? undefined,
  price: Number(r.price), 
  cost: Number(r.cost),
  itbis: !!r.itbis,
  image: r.image ?? '',
  stock: Number(r.stock),
  unit: normalizeUnitCode(r.unit),
  tracksStock: r.tracks_stock ?? true,
  esServicio: r.es_servicio ?? false,
  locationId: r.location_id ?? undefined,
  entryDate: r.entry_date ?? undefined,
  modificationDate: r.modification_date ?? undefined,
  wholesalePrice: r.wholesale_price != null ? Number(r.wholesale_price) : undefined,
  wholesaleMinQuantity: r.wholesale_min_quantity != null ? Number(r.wholesale_min_quantity) : undefined,
  branchId: r.branch_id ?? undefined,
  soldLoose: r.sold_loose ?? true,
  presentations: (r.product_presentations ?? []).map(rowToPresentation),
  isVehicle: r.is_vehicle ?? false,
});
// `sold_loose` no viaja aquí a propósito: solo lo escriben `save_product_presentations`
// e `import_product_presentations`, que lo guardan junto con las presentaciones en la
// misma transacción. Mandarlo en un update suelto dejaría un producto "no se vende
// suelto" sin presentaciones, o al revés.
export const productToRow = (p: Partial<Product>) => ({
  code: p.code ?? null, 
  category_id: p.categoryId ?? null,
  name: p.name, 
  description: p.description ?? null,
  supplier_id: p.supplierId ?? null,
  price: p.price, 
  cost: p.cost,
  itbis: p.itbis ?? false,
  image: p.image ?? null,
  // El stock de un artículo-vehículo lo cuenta la base con sus unidades: no se
  // manda (con el diálogo abierto pudo venderse una y la foto quedaría vieja).
  ...(p.isVehicle ? {} : { stock: p.stock ?? 0 }),
  unit: p.unit ?? DEFAULT_UNIT_CODE,
  tracks_stock: p.tracksStock ?? true,
  // Solo si quien llama lo aporta: la importación de inventario no lo conoce, y
  // mandarlo como false apagaría el servicio de un producto que se actualiza.
  ...(p.esServicio !== undefined ? { es_servicio: p.esServicio } : {}),
  location_id: p.locationId ?? null,
  entry_date: p.entryDate ?? null,
  modification_date: p.modificationDate ?? null,
  wholesale_price: p.wholesalePrice ?? null,
  wholesale_min_quantity: p.wholesaleMinQuantity ?? null,
  // branch_id es la identidad del artículo, no un campo del formulario. Solo se
  // envía cuando quien llama lo aporta (alta e importación). Mandarlo como null
  // en una edición rompía TODA edición: la columna es NOT NULL.
  ...(p.branchId !== undefined ? { branch_id: p.branchId } : {}),
  // Igual que es_servicio: solo si quien llama lo aporta (la importación no lo conoce).
  ...(p.isVehicle !== undefined ? { is_vehicle: p.isVehicle } : {}),
});

// ---------- Product Category ----------
export const rowToProductCategory = (r: any): ProductCategory => ({
  id: r.id,
  name: r.name,
});
export const productCategoryToRow = (c: Partial<ProductCategory>) => ({
  name: c.name,
});

// ---------- Product Location ----------
export const rowToProductLocation = (r: any): ProductLocation => ({
  id: r.id,
  name: r.name,
});
export const productLocationToRow = (l: Partial<ProductLocation>) => ({
  name: l.name,
});

// ---------- Customer ----------
export const rowToCustomer = (r: any): Customer => ({
  id: r.id, name: r.name, phone: r.phone ?? '', email: r.email ?? undefined,
  address: r.address ?? undefined, rnc: r.rnc ?? undefined, birthdate: r.birthdate ?? undefined,
  ncfType: r.ncf_type, notes: r.notes ?? undefined, creditBalance: Number(r.credit_balance ?? 0),
  creditLimit: r.credit_limit != null ? Number(r.credit_limit) : null,
  discountPercentage: Number(r.discount_percentage ?? 0),
  loyaltyPurchaseCount: Number(r.loyalty_purchase_count ?? 0),
  createdAt: r.created_at,
  createdBy: r.created_by,
  createdByName: r.profiles?.name || undefined,
  branchId: r.branch_id ?? undefined,
  nickname: r.nickname ?? undefined,
  workplace: r.workplace ?? undefined,
  zone: r.zone ?? undefined,
  collectionAddress: r.collection_address ?? undefined,
  collectionReference: r.collection_reference ?? undefined,
});
// branch_id tampoco se manda: lo pone addCustomer al crear y no debe cambiar al
// editar — moverlo de sucursal es otra cosa, no un renombrado.
// credit_balance NO se manda: solo lo escribe el servidor (triggers de venta y
// RPCs de abono); en el insert aplica el default 0 de la base.
export const customerToRow = (c: Partial<Customer>) => ({
  name: c.name, phone: c.phone ?? null, email: c.email ?? null, address: c.address ?? null,
  rnc: c.rnc ?? null, 
  birthdate: c.birthdate && c.birthdate.trim() !== '' ? c.birthdate : null, 
  ncf_type: c.ncfType ?? 'consumer',
  notes: c.notes ?? null, credit_limit: c.creditLimit ?? null,
  discount_percentage: c.discountPercentage ?? 0,
  // Datos de cobranza: solo si vienen, para que una edición desde otra pantalla
  // (o sin el módulo Motopréstamos) no los borre.
  ...(c.nickname !== undefined ? { nickname: c.nickname.trim() || null } : {}),
  ...(c.workplace !== undefined ? { workplace: c.workplace.trim() || null } : {}),
  ...(c.zone !== undefined ? { zone: c.zone.trim() || null } : {}),
  ...(c.collectionAddress !== undefined ? { collection_address: c.collectionAddress.trim() || null } : {}),
  ...(c.collectionReference !== undefined ? { collection_reference: c.collectionReference.trim() || null } : {}),
});

export const rowToGuarantor = (r: any): CustomerGuarantor => ({
  id: r.id, customerId: r.customer_id, name: r.name, idDoc: r.id_doc ?? undefined,
  phone: r.phone ?? undefined, address: r.address ?? undefined, relationship: r.relationship ?? undefined,
});
export const guarantorToRow = (g: Omit<CustomerGuarantor, 'id'>) => ({
  customer_id: g.customerId, name: g.name.trim(), id_doc: g.idDoc?.trim() || null,
  phone: g.phone?.trim() || null, address: g.address?.trim() || null, relationship: g.relationship?.trim() || null,
});
export const rowToReference = (r: any): CustomerReference => ({
  id: r.id, customerId: r.customer_id, name: r.name,
  phone: r.phone ?? undefined, relationship: r.relationship ?? undefined,
});
export const referenceToRow = (x: Omit<CustomerReference, 'id'>) => ({
  customer_id: x.customerId, name: x.name.trim(),
  phone: x.phone?.trim() || null, relationship: x.relationship?.trim() || null,
});

// ---------- Branch ----------
export const rowToBranch = (r: any): Branch => ({
  id: r.id,
  name: r.name,
  location: r.location ?? '',
  isActive: r.is_active ?? true,
  itbisIncluded: !!r.itbis_included,
  logoUrl: r.logo_url ?? undefined,
  ticketLogoUrl: r.ticket_logo_url ?? undefined,
  inheritsCompanyProfile: r.inherits_company_profile ?? true,
  displayName: r.display_name ?? undefined,
  phone: r.phone ?? undefined,
  rnc: r.rnc ?? undefined,
  address: r.address ?? undefined,
  receiptFooter: r.receipt_footer ?? undefined,
  instagram: r.instagram ?? undefined,
  facebook: r.facebook ?? undefined,
  email: r.email ?? undefined,
  cajaEnabled: r.caja_enabled ?? false,
  financingEnabled: r.financing_enabled ?? true,
  // null = la sucursal no tiene valor propio y hereda el de la empresa; se
  // deja como undefined para que el `??` de quien lo consuma haga la herencia.
  defaultInterestRate: r.default_interest_rate != null ? Number(r.default_interest_rate) : undefined,
  lateFeeRate: r.late_fee_rate != null ? Number(r.late_fee_rate) : undefined,
  lateFeeMode: r.late_fee_mode ?? undefined,
  lateFeeGraceDays: r.late_fee_grace_days != null ? Number(r.late_fee_grace_days) : undefined,
  lateFeeMaxRate: r.late_fee_max_rate != null ? Number(r.late_fee_max_rate) : undefined,
  financingInterestMode: r.financing_interest_mode ?? undefined,
  financingDefaultFrequency: r.financing_default_frequency ?? undefined,
  financingDefaultInstallments: r.financing_default_installments != null
    ? Number(r.financing_default_installments) : undefined,
});
export const branchToRow = (b: Partial<Branch>) => ({
  name: b.name,
  location: b.location ?? null,
  itbis_included: b.itbisIncluded ?? false,
  logo_url: b.logoUrl ?? null,
  ticket_logo_url: b.ticketLogoUrl ?? null,
  inherits_company_profile: b.inheritsCompanyProfile ?? true,
  display_name: b.displayName?.trim() || null,
  phone: b.phone?.trim() || null,
  rnc: b.rnc?.trim() || null,
  address: b.address?.trim() || null,
  receipt_footer: b.receiptFooter?.trim() || null,
  instagram: b.instagram?.trim() || null,
  facebook: b.facebook?.trim() || null,
  email: b.email?.trim() || null,
  caja_enabled: b.cajaEnabled ?? false,
  financing_enabled: b.financingEnabled ?? true,
  // undefined = "hereda": se guarda NULL, no el valor de la empresa. Guardar
  // una copia haría que la sucursal dejara de seguir el ajuste de la empresa
  // sin que nadie lo pidiera.
  default_interest_rate: b.defaultInterestRate ?? null,
  late_fee_rate: b.lateFeeRate ?? null,
  late_fee_mode: b.lateFeeMode ?? null,
  late_fee_grace_days: b.lateFeeGraceDays ?? null,
  late_fee_max_rate: b.lateFeeMaxRate ?? null,
  financing_interest_mode: b.financingInterestMode ?? null,
  financing_default_frequency: b.financingDefaultFrequency ?? null,
  financing_default_installments: b.financingDefaultInstallments ?? null,
});

// ---------- Supplier ----------
export const rowToSupplier = (r: any): Supplier => ({
  id: r.id, name: r.name, contactPerson: r.contact_person ?? '', phone: r.phone ?? '',
  email: r.email ?? '', address: r.address ?? '', rnc: r.rnc ?? '',
  tradeName: r.trade_name ?? '',
  creditDays: r.credit_days ?? null,
  expenseType606: r.expense_type_606 ?? '',
  bankName: r.bank_name ?? '',
  bankAccountType: r.bank_account_type === 'ahorro' || r.bank_account_type === 'corriente' ? r.bank_account_type : null,
  bankAccountNumber: r.bank_account_number ?? '',
  notes: r.notes ?? '',
});
// Texto vacío se guarda como null (las columnas nuevas tienen checks).
const textoONull = (v: string | null | undefined) => (v && v.trim() ? v.trim() : null);
export const supplierToRow = (s: Partial<Supplier>) => ({
  name: s.name,
  contact_person: s.contactPerson ?? null,
  phone: s.phone ?? null,
  email: s.email ?? null,
  address: s.address ?? null,
  rnc: s.rnc ?? null,
  trade_name: textoONull(s.tradeName),
  credit_days: s.creditDays ?? null,
  expense_type_606: textoONull(s.expenseType606),
  bank_name: textoONull(s.bankName),
  bank_account_type: s.bankAccountType ?? null,
  bank_account_number: textoONull(s.bankAccountNumber),
  notes: textoONull(s.notes),
});

// ---------- Cuentas por Pagar (facturas de suplidores) ----------
// Solo lectura + RPCs: no hay *ToRow — las facturas las crea
// create_supplier_invoice y los abonos register_supplier_payment.
export const rowToSupplierInvoiceItem = (r: any): SupplierInvoiceItem => ({
  id: r.id,
  invoiceId: r.invoice_id,
  productId: r.product_id ?? undefined,
  description: r.description,
  quantity: Number(r.quantity),
  unitCost: Number(r.unit_cost),
  itbisAmount: Number(r.itbis_amount ?? 0),
  presentation: rowToLinePresentation(r),
});

export const rowToSupplierPayment = (r: any): SupplierPayment => ({
  id: r.id,
  invoiceId: r.invoice_id,
  supplierId: r.supplier_id,
  amount: Number(r.amount),
  method: r.method ?? 'cash',
  reference: r.reference ?? undefined,
  notes: r.notes ?? undefined,
  userName: r.user_name ?? undefined,
  date: new Date(r.date),
  branchId: r.branches?.name ?? '',
  voidedAt: r.voided_at ? new Date(r.voided_at) : undefined,
  voidedByName: r.voided_by_name ?? undefined,
  voidReason: r.void_reason ?? undefined,
});

export const rowToSupplierInvoice = (r: any): SupplierInvoice => ({
  id: r.id,
  supplierId: r.supplier_id,
  supplier: r.suppliers ? rowToSupplier(r.suppliers) : undefined,
  branchId: r.branches?.name ?? '',
  invoiceNumber: r.invoice_number ?? undefined,
  issueDate: r.issue_date,
  dueDate: r.due_date ?? undefined,
  paymentDate: r.payment_date ?? undefined,
  status: r.status,
  subtotalGoods: Number(r.subtotal_goods ?? 0),
  subtotalServices: Number(r.subtotal_services ?? 0),
  total: Number(r.total ?? 0),
  amountPaid: Number(r.amount_paid ?? 0),
  balance: Number(r.balance ?? 0),
  ncf: r.ncf ?? undefined,
  ncfModified: r.ncf_modified ?? undefined,
  expenseType: r.expense_type ?? undefined,
  itbisFacturado: Number(r.itbis_facturado ?? 0),
  itbisRetenido: Number(r.itbis_retenido ?? 0),
  itbisProporcionalidad: Number(r.itbis_proporcionalidad ?? 0),
  itbisLlevadoCosto: Number(r.itbis_llevado_costo ?? 0),
  isrRetentionType: r.isr_retention_type ?? undefined,
  isrRetentionAmount: Number(r.isr_retention_amount ?? 0),
  impuestoSelectivo: Number(r.impuesto_selectivo ?? 0),
  otrosImpuestos: Number(r.otros_impuestos ?? 0),
  propinaLegal: Number(r.propina_legal ?? 0),
  paymentForm: r.payment_form ?? undefined,
  notes: r.notes ?? undefined,
  userName: r.user_name ?? undefined,
  createdAt: new Date(r.created_at),
  items: (r.supplier_invoice_items ?? []).map(rowToSupplierInvoiceItem),
  payments: (r.supplier_payments ?? [])
    .map(rowToSupplierPayment)
    .sort((a: SupplierPayment, b: SupplierPayment) => a.date.getTime() - b.date.getTime()),
});

// jsonb devuelto por register_supplier_payment.
export const rowToSupplierPaymentResult = (r: any): SupplierPaymentResult => ({
  paymentId: r.payment_id,
  amount: Number(r.amount),
  remainingBalance: Number(r.remaining_balance ?? 0),
  status: r.status,
});

// ---------- Expense ----------
export const rowToExpense = (r: any): Expense => ({
  id: r.id, date: new Date(r.date), description: r.description, amount: Number(r.amount),
  // branchId es el NOMBRE de la sucursal (join branches(name)), igual que Sale.
  category: r.category ?? '', branchId: r.branches?.name ?? '',
  rnc: r.rnc ?? undefined, ncf: r.ncf ?? undefined,
  expenseType: r.expense_type ?? undefined,
  itbisAmount: Number(r.itbis_amount ?? 0),
  isGoods: !!r.is_goods,
  paymentForm: r.payment_form ?? undefined,
  userName: r.user_name ?? undefined,
});

// branchUuid ya resuelto por el provider (nombre → uuid).
export const expenseToRow = (e: Omit<Expense, 'id'>, branchUuid: string | null) => ({
  date: e.date.toISOString(),
  description: e.description,
  amount: e.amount,
  category: e.category || null,
  branch_id: branchUuid,
  rnc: e.rnc?.trim() || null,
  ncf: e.ncf?.trim().toUpperCase() || null,
  expense_type: e.expenseType || null,
  itbis_amount: e.itbisAmount ?? 0,
  is_goods: e.isGoods ?? false,
  payment_form: e.paymentForm || null,
  user_name: e.userName ?? null,
});

// ---------- CompanyProfile ----------
// `ecfActiva` no es una columna: la calcula la RPC ecf_activa y la aporta quien
// carga el perfil. Sin ella (o si la RPC falla), la empresa no emite e-CF.
export const rowToCompanyProfile = (r: any, ecfActiva = false): CompanyProfile => ({
  name: r.name ?? '', phone: r.phone ?? '', rnc: r.rnc ?? '', address: r.address ?? '',
  isFormalized: !!r.is_formalized, ncfEnabled: !!r.ncf_enabled, ecfActiva,
  socialMedia: { instagram: r.instagram ?? '', facebook: r.facebook ?? '' },
  email: r.email ?? '',
  logoUrl: r.logo_url ?? '', ticketLogoUrl: r.ticket_logo_url ?? '', receiptFooter: r.receipt_footer ?? '',
  ticketNameDisplay: (r.ticket_name_display ?? 'company') as CompanyProfile['ticketNameDisplay'],
  headerNameDisplay: (r.header_name_display ?? 'company') as CompanyProfile['headerNameDisplay'],
  ticketSocialDisplay: (r.ticket_social_display ?? 'company') as CompanyProfile['ticketSocialDisplay'],
  linkSlug: r.link_slug ?? '',
  receiptCustomerInfoEnabled: !!r.receipt_customer_info_enabled,
  // Sin la columna (lectura vieja en caché) se usa el mismo default que la base.
  receiptCustomerFields: r.receipt_customer_fields != null
    ? normalizarCamposCliente(r.receipt_customer_fields)
    : ['address', 'phone'],
  lateFeeRate: Number(r.late_fee_rate ?? 5),
  lateFeeMode: (r.late_fee_mode ?? 'once') as CompanyProfile['lateFeeMode'],
  lateFeeGraceDays: Number(r.late_fee_grace_days ?? 0),
  lateFeeMaxRate: Number(r.late_fee_max_rate ?? 0),
  defaultInterestRate: Number(r.default_interest_rate ?? 3.5),
  financingInterestMode: (r.financing_interest_mode ?? 'monthly_prorated') as CompanyProfile['financingInterestMode'],
  financingDefaultFrequency: (r.financing_default_frequency ?? 'monthly') as CompanyProfile['financingDefaultFrequency'],
  financingDefaultInstallments: Number(r.financing_default_installments ?? 12),
  loanLateFeeRate: Number(r.loan_late_fee_rate ?? 5),
  loanLateFeeMode: (r.loan_late_fee_mode ?? 'once') as CompanyProfile['loanLateFeeMode'],
  loanLateFeeGraceDays: Number(r.loan_late_fee_grace_days ?? 0),
  loanLateFeeMaxRate: Number(r.loan_late_fee_max_rate ?? 0),
  defaultLoanInterestRate: Number(r.default_loan_interest_rate ?? 5),
  loyaltyEnabled: !!r.loyalty_enabled,
  loyaltyPurchasesRequired: r.loyalty_purchases_required != null ? Number(r.loyalty_purchases_required) : null,
  loyaltyRewardDescription: r.loyalty_reward_description ?? '',
  loyaltyCouponValidDays: Number(r.loyalty_coupon_valid_days ?? 30),
});
// name se envía siempre; el trigger trg_lock_company_name ignora el cambio si
// quien actualiza no es super admin (solo él puede renombrar la empresa).
export const companyProfileToRow = (p: Partial<CompanyProfile>) => ({
  name: p.name, phone: p.phone ?? null, rnc: p.rnc ?? null, address: p.address ?? null,
  instagram: p.socialMedia?.instagram ?? null, facebook: p.socialMedia?.facebook ?? null,
  email: p.email?.trim() || null,
  logo_url: p.logoUrl ?? null, ticket_logo_url: p.ticketLogoUrl ?? null, receipt_footer: p.receiptFooter ?? null,
  ticket_name_display: p.ticketNameDisplay ?? 'company',
  header_name_display: p.headerNameDisplay ?? 'company',
  ticket_social_display: p.ticketSocialDisplay ?? 'company',
  // Vacío se guarda como null, que es lo que la función interpreta como
  // "derívalo del nombre". Guardar '' rompería el enlace: quedaría //c/.
  link_slug: p.linkSlug?.trim() ? p.linkSlug.trim() : null,
});

// ---------- Sale (con sale_items y customer embebidos) ----------
// La unidad viene de la copia guardada en la línea, no del producto actual: el
// recibo histórico debe reimprimirse igual aunque el producto haya cambiado.
const rowToCartItem = (i: any): CartItem => ({
  cartItemId: i.id,
  quantity: Number(i.quantity),
  // Columna nueva (4C): si aún no llega, cuenta como nada devuelto.
  returnedQuantity: Number(i.returned_quantity ?? 0),
  customPrice: i.custom_price != null ? Number(i.custom_price) : undefined,
  // Costo real de esta venta. null (ventas viejas, anteriores a la columna) se
  // deja en undefined para distinguirlo de un costo que de verdad era 0.
  cost: i.cost != null ? Number(i.cost) : undefined,
  // Marca de la base: `product_id` nulo no basta (el legacy trae miles de líneas
  // sin producto emparejar que no son ventas rápidas).
  isQuick: !!i.is_quick,
  // Presentación vendida (copia de ese momento); undefined = línea suelta.
  presentation: rowToLinePresentation(i),
  product: {
    id: i.product_id ?? '', name: i.product_name, price: Number(i.price), cost: 0,
    itbis: !!i.itbis, image: '', stock: 0, code: '', unit: normalizeUnitCode(i.unit),
    // Línea ya vendida: el inventario no se recalcula desde aquí. Un artículo
    // rápido nunca lo controló.
    tracksStock: !i.is_quick,
  },
});

export const rowToFinancingInstallment = (r: any): FinancingInstallment => ({
  id: r.id,
  saleId: r.sale_id,
  number: Number(r.installment_number),
  dueDate: r.due_date,
  amount: Number(r.amount),
  paidAmount: Number(r.paid_amount),
  lateFeePaid: Number(r.late_fee_paid),
  status: r.status,
  paidAt: r.paid_at ?? undefined,
});

export const rowToFinancingAmendment = (r: any): FinancingAmendment => ({
  id: r.id,
  saleId: r.sale_id,
  reason: r.reason,
  before: r.details_before,
  after: r.details_after,
  changedByName: r.changed_by_name ?? undefined,
  createdAt: new Date(r.created_at),
});

// Respuesta de `refinance_quote` (jsonb). Los numeric pueden llegar como
// número o como texto: se normalizan todos.
export const rowToRefinanceQuote = (r: any): RefinanceQuote => ({
  kind: r.kind,
  id: r.id,
  customerId: r.customer_id,
  pendingBalance: Number(r.pending_balance),
  pendingCapital: Number(r.pending_capital),
  unearnedInterest: Number(r.unearned_interest),
  lateFeeDue: Number(r.late_fee_due),
  planPrincipal: Number(r.plan_principal),
  planDebt: Number(r.plan_debt),
  firstInstallment: r.first_installment != null ? Number(r.first_installment) : null,
  today: r.today,
  terms: {
    interestRate: Number(r.terms?.interestRate ?? 0),
    installments: Number(r.terms?.installments ?? 1),
    frequency: r.terms?.frequency ?? 'monthly',
    interestMode: r.terms?.interestMode ?? 'monthly_prorated',
  },
  newLateFee: {
    rate: Number(r.new_late_fee?.rate ?? 0),
    mode: r.new_late_fee?.mode ?? 'once',
    graceDays: Number(r.new_late_fee?.graceDays ?? 0),
    maxRate: Number(r.new_late_fee?.maxRate ?? 0),
  },
});

export const rowToRefinancing = (r: any): Refinancing => ({
  id: r.id,
  kind: r.kind,
  loanId: r.loan_id ?? undefined,
  newLoanId: r.new_loan_id ?? undefined,
  saleId: r.sale_id ?? undefined,
  baseMode: r.base_mode,
  pendingBalance: Number(r.pending_balance),
  pendingCapital: Number(r.pending_capital),
  unearnedInterest: Number(r.unearned_interest),
  lateFeeAmount: Number(r.late_fee_amount ?? 0),
  lateFeeAction: r.late_fee_action ?? undefined,
  additionalAmount: Number(r.additional_amount ?? 0),
  newPrincipal: Number(r.new_principal),
  reason: r.reason,
  createdByName: r.created_by_name ?? undefined,
  createdAt: new Date(r.created_at),
});

export const rowToCreditPayment = (r: any): CreditPayment => ({
  id: r.id,
  saleId: r.sale_id ?? undefined,
  customerId: r.customer_id ?? '',
  customerName: r.customers?.name ?? undefined,
  kind: r.kind ?? (r.sale_id ? 'sale' : 'customer'),
  amount: Number(r.amount),
  lateFeePaid: Number(r.late_fee_paid ?? 0),
  method: r.method ?? 'cash',
  reference: r.reference ?? undefined,
  notes: r.notes ?? undefined,
  userName: r.user_name ?? undefined,
  date: new Date(r.date),
  branchId: r.branches?.name ?? '',
  voidedAt: r.voided_at ? new Date(r.voided_at) : undefined,
  voidedByName: r.voided_by_name ?? undefined,
  voidReason: r.void_reason ?? undefined,
});

// jsonb devuelto por register_sale_payment / register_customer_payment.
export const rowToPaymentResult = (r: any): PaymentResult => ({
  paymentId: r.payment_id,
  amount: Number(r.amount),
  lateFeePaid: Number(r.late_fee_paid ?? 0),
  principalPaid: Number(r.principal_paid ?? 0),
  remainingBalance: Number(r.remaining_balance ?? 0),
  installmentsPaid: r.installments_paid != null ? Number(r.installments_paid) : null,
  installmentsTotal: r.installments_total != null ? Number(r.installments_total) : null,
  customerBalance: r.customer_balance != null ? Number(r.customer_balance) : null,
  salesTouched: r.sales_touched != null ? Number(r.sales_touched) : undefined,
});

// ---------- e-CF (fila de ecf_documentos, sin request_json) ----------
// Sirve igual para el embed de la venta y para lo que responde `ecf-emitir`.
export const rowToEcfDocumento = (r: any): EcfDocumento => ({
  id: r.id,
  tipoEcf: Number(r.tipo_ecf),
  encf: r.encf,
  estado: r.estado,
  securityCode: r.security_code ?? undefined,
  qrUrl: r.qr_url ?? undefined,
  signedAt: r.signed_at ?? undefined,
  mensajesDgii: Array.isArray(r.mensajes_dgii)
    ? r.mensajes_dgii.map((m: any) => ({ codigo: Number(m.codigo), valor: sinNombreDelProveedor(String(m.valor ?? '')) }))
    : [],
  reemplazadoPor: r.reemplazado_por ?? undefined,
  createdAt: new Date(r.created_at),
});

export const rowToSale = (r: any): Sale => ({
  id: r.id,
  items: (r.sale_items ?? []).map(rowToCartItem),
  subtotal: Number(r.subtotal), itbisAmount: Number(r.itbis_amount), total: Number(r.total),
  itbisIncluded: !!r.itbis_included,
  propinaLegal: Number(r.propina_legal ?? 0),
  paymentMethod: r.payment_method, paymentStatus: r.payment_status, amountPaid: Number(r.amount_paid),
  paymentReference: r.payment_reference ?? undefined,
  customer: r.customers ? rowToCustomer(r.customers) : undefined,
  customerId: r.customer_id ?? undefined,
  createdAt: new Date(r.created_at),
  // La app usa el NOMBRE de la sucursal como identidad (filtros, recibos);
  // en la base es branch_id uuid — al leer se traduce con el join branches(name).
  branchId: r.branches?.name ?? '',
  financingDetails: r.financing_details ?? undefined,
  installments: (r.financing_installments ?? [])
    .map(rowToFinancingInstallment)
    .sort((a: FinancingInstallment, b: FinancingInstallment) => a.number - b.number),
  payments: [],
  notes: r.notes ?? undefined, userName: r.user_name ?? undefined, userEmail: r.user_email ?? undefined,
  sellerId: r.seller_id ?? undefined, sellerName: r.seller_name ?? undefined,
  commissionRate: r.commission_rate != null ? Number(r.commission_rate) : undefined,
  ncf: r.ncf ?? undefined, ncfType: r.ncf_type, ncfRequested: !!r.ncf_requested,
  quoteId: r.quote_id ?? undefined,
  restaurantOrderId: r.restaurant_order_id ?? undefined,
  hotelStayId: r.hotel_stay_id ?? undefined,
  couponId: r.coupon_id ?? undefined,
  cancelledAt: r.cancelled_at ? new Date(r.cancelled_at) : undefined,
  recoveredAt: r.recovered_at ? new Date(r.recovered_at) : undefined,
  writtenOffAmount: r.written_off_amount != null ? Number(r.written_off_amount) : undefined,
  // El embed trae todos los documentos de la venta (el rechazado y el que lo
  // reemplazó): solo cuenta el vigente.
  ecf: documentoVigente((r.ecf_documentos ?? []).map(rowToEcfDocumento)),
  ...rowToNotasDeVenta(r.credit_notes),
  returnedTotal: Number(r.returned_total ?? 0),
  returnedSubtotal: Number(r.returned_subtotal ?? 0),
  returnedItbis: Number(r.returned_itbis ?? 0),
  returnedPropina: Number(r.returned_propina ?? 0),
});

// Las notas de crédito embebidas en la venta: la «entera» (anulación o
// recuperación, solo una) va en `notaCredito` y las devoluciones parciales en
// `devoluciones`. PostgREST las entrega como lista; también se acepta un objeto.
const rowToNotasDeVenta = (embed: any): Pick<Sale, 'notaCredito' | 'devoluciones'> => {
  const { entera, devoluciones } = separarNotas<any>(embed);
  return {
    notaCredito: rowToNotaCreditoDeVenta(entera),
    devoluciones: devoluciones.map(rowToNotaCreditoDeVenta).filter((n): n is NotaCreditoDeVenta => !!n),
  };
};

// Una nota embebida en la venta, con su E34 vigente.
export const rowToNotaCreditoDeVenta = (embed: any): NotaCreditoDeVenta | undefined => {
  const n = Array.isArray(embed) ? embed[0] : embed;
  if (!n?.id) return undefined;
  return {
    id: n.id,
    ncf: n.ncf ?? undefined,
    total: Number(n.total ?? 0),
    ecf: documentoVigente((n.ecf_documentos ?? []).map(rowToEcfDocumento)),
    kind: n.kind === 'recuperacion' ? 'recuperacion' : n.kind === 'devolucion' ? 'devolucion' : 'anulacion',
    createdAt: n.created_at ? new Date(n.created_at) : undefined,
    reason: n.reason ?? undefined,
    refundMethod: n.refund_method ?? undefined,
    items: Array.isArray(n.items)
      ? n.items.map((x: any) => ({ nombre: String(x.nombre ?? ''), precio: Number(x.precio ?? 0), devuelto: Number(x.devuelto ?? 0) }))
      : undefined,
  };
};

// ---------- NCF anulado (Formato 608) ----------
export const rowToVoidedNcf = (r: any): VoidedNcf => ({
  id: r.id,
  ncf: r.ncf,
  voidedDate: r.voided_date,
  reasonCode: r.reason_code,
  notes: r.notes ?? undefined,
  userName: r.user_name ?? undefined,
  createdAt: new Date(r.created_at),
});

// ---------- Nota de crédito (anulación de venta) ----------
export const rowToCreditNote = (r: any): CreditNote => ({
  id: r.id,
  saleId: r.sale_id,
  customerId: r.customer_id ?? undefined,
  customerName: r.customers?.name ?? undefined,
  customerRnc: r.customers?.rnc ?? undefined,
  ncf: r.ncf ?? undefined,
  ncfModified: r.ncf_modified ?? undefined,
  subtotal: Number(r.subtotal ?? 0),
  itbisAmount: Number(r.itbis_amount ?? 0),
  total: Number(r.total ?? 0),
  refundMethod: r.refund_method ?? undefined,
  reason: r.reason ?? undefined,
  userName: r.user_name ?? undefined,
  createdAt: new Date(r.created_at),
  kind: r.kind === 'recuperacion' ? 'recuperacion' : r.kind === 'devolucion' ? 'devolucion' : 'anulacion',
  saleCreatedAt: r.sales?.created_at ? new Date(r.sales.created_at) : undefined,
  // Anulación: la de la venta; recuperación: 0; devolución: la suya.
  propinaLegal: propinaDeLaNota(r),
});

// branchUuid ya resuelto por el provider (nombre → uuid).
// customer_id '0' = Cliente Genérico (solo existe en el cliente) → NULL.
export const saleToRow = (s: Omit<Sale, 'id'>, branchUuid: string | null) => ({
  branch_id: branchUuid,
  customer_id: isUuid(s.customerId) ? s.customerId : null,
  subtotal: s.subtotal, itbis_amount: s.itbisAmount, total: s.total,
  itbis_included: s.itbisIncluded ?? false,
  payment_method: s.paymentMethod, payment_status: s.paymentStatus, amount_paid: s.amountPaid,
  payment_reference: s.paymentReference ?? null, ncf: s.ncf ?? null, ncf_type: s.ncfType,
  ncf_requested: s.ncfRequested ?? false,
  down_payment_method: s.downPaymentMethod ?? null,
  down_payment_reference: s.downPaymentReference ?? null,
  notes: s.notes ?? null, financing_details: s.financingDetails ?? null,
  user_name: s.userName ?? null, user_email: s.userEmail ?? null,
  quote_id: isUuid(s.quoteId) ? s.quoteId : null,
  coupon_id: isUuid(s.couponId) ? s.couponId : null,
  // Solo si se eligió otro vendedor en el cobro; sin él la base pone a quien cobra.
  ...(isUuid(s.sellerId) ? { seller_id: s.sellerId } : {}),
  // Venta de un caso del taller: la base comprueba sus líneas y lo marca cobrado.
  ...(isUuid(s.serviceId) ? { service_id: s.serviceId } : {}),
  // Venta de un pedido del restaurante: la base comprueba sus platos y lo marca cobrado.
  ...(isUuid(s.restaurantOrderId) ? { restaurant_order_id: s.restaurantOrderId } : {}),
  // Venta de una estadía del hotel: la base comprueba que sus líneas sean las de la cuenta.
  ...(isUuid(s.hotelStayId) ? { hotel_stay_id: s.hotelStayId } : {}),
  // Propina legal (10 %): solo la lleva un pedido del restaurante; la base la comprueba.
  ...(s.propinaLegal ? { propina_legal: s.propinaLegal } : {}),
});

// ---------- Coupon (fidelidad) ----------
export const rowToCoupon = (r: any): Coupon => ({
  id: r.id,
  customerId: r.customer_id,
  code: r.code,
  rewardDescription: r.reward_description,
  milestoneCount: Number(r.milestone_count),
  status: r.status,
  issuedAt: r.issued_at,
  expiresAt: r.expires_at,
  redeemedAt: r.redeemed_at ?? undefined,
  redeemedSaleId: r.redeemed_sale_id ?? undefined,
});

// ---------- Quote (con quote_items y customer embebidos) ----------
const rowToQuoteItem = (i: any): CartItem => ({
  cartItemId: i.id,
  quantity: Number(i.quantity),
  customPrice: i.custom_price != null ? Number(i.custom_price) : undefined,
  // Costo cotizado de un artículo rápido; nulo (sin costo) se deja en undefined.
  cost: i.cost != null ? Number(i.cost) : undefined,
  isQuick: !!i.is_quick,
  // Presentación cotizada (copia de ese momento); undefined = línea suelta.
  presentation: rowToLinePresentation(i),
  product: {
    id: i.product_id ?? '', name: i.product_name, price: Number(i.price), cost: 0,
    itbis: !!i.itbis, image: '', stock: 0, code: '', unit: normalizeUnitCode(i.unit),
    // Línea ya vendida: el inventario no se recalcula desde aquí. Un artículo
    // rápido nunca lo controló.
    tracksStock: !i.is_quick,
  },
});

export const rowToQuote = (r: any): Quote => ({
  id: r.id,
  items: (r.quote_items ?? []).map(rowToQuoteItem),
  customer: r.customers ? rowToCustomer(r.customers) : undefined,
  customerId: r.customer_id ?? undefined,
  status: r.status,
  validUntil: r.valid_until ?? undefined,
  subtotal: Number(r.subtotal), itbisAmount: Number(r.itbis_amount), total: Number(r.total),
  notes: r.notes ?? undefined,
  userName: r.user_name ?? undefined,
  branchId: r.branches?.name ?? '',
  createdAt: new Date(r.created_at),
});

export const quoteToRow = (q: Omit<Quote, 'id' | 'items' | 'createdAt'>, branchUuid: string | null) => ({
  branch_id: branchUuid,
  customer_id: isUuid(q.customerId) ? q.customerId : null,
  status: q.status,
  valid_until: q.validUntil ?? null,
  subtotal: q.subtotal, itbis_amount: q.itbisAmount, total: q.total,
  notes: q.notes ?? null,
  user_name: q.userName ?? null,
});

export const quoteItemToRow = (item: CartItem, quoteId: string) => ({
  quote_id: quoteId, product_id: item.product.id || null, product_name: item.product.name,
  quantity: item.quantity, price: item.product.price,
  custom_price: item.customPrice ?? null, itbis: item.product.itbis,
  unit: item.product.unit ?? DEFAULT_UNIT_CODE,
  // Mismo criterio que `addSale`: el costo solo se guarda en líneas rápidas, para
  // que al convertir la cotización en venta no se pierda.
  is_quick: !!item.isQuick,
  cost: item.isQuick ? item.cost ?? null : null,
  // Una cotización no mueve stock, así que guarda la presentación tal cual la vio
  // el cliente. Al convertirla en venta el servidor revalida contra la presentación
  // vigente (por `presentation_id`) y toma de ahí nombre y unidades.
  presentation_id: item.presentation?.id ?? null,
  presentation_name: item.presentation?.name ?? null,
  units_per: item.presentation?.units ?? 1,
});

export const saleItemToRow = (item: CartItem, saleId: string) => ({
  sale_id: saleId, product_id: item.product.id || null, product_name: item.product.name,
  quantity: item.quantity, price: item.product.price,
  custom_price: item.customPrice ?? null, itbis: item.product.itbis,
  unit: item.product.unit ?? DEFAULT_UNIT_CODE,
});

// ---------- Taller (services) ----------
// Para leer un servicio del catálogo con su artículo y lo que lleva: select(SERVICE_TYPE_SELECT).
export const SERVICE_TYPE_SELECT =
  '*, products(price, itbis), service_type_products(product_id, quantity, position, products(name, price, stock, tracks_stock, unit, is_active))';
export const rowToServiceType = (r: any): import('@/lib/types').ServiceType => ({
  id: r.id,
  name: r.name,
  description: r.description ?? undefined,
  basePrice: Number(r.base_price ?? 0),
  branchId: r.branch_id ?? undefined,
  productId: r.product_id ?? undefined,
  equipmentTypeId: r.equipment_type_id ?? undefined,
  partCategoryId: r.part_category_id ?? undefined,
  warrantyDays: r.warranty_days ?? undefined,
  durationMin: r.duration_min ?? undefined,
  commissionRate: r.commission_rate != null ? Number(r.commission_rate) : undefined,
  commissionAmount: r.commission_amount != null ? Number(r.commission_amount) : undefined,
  repeatEveryDays: r.repeat_every_days ?? undefined,
  atCustomerDefault: !!r.at_customer_default,
  isActive: r.is_active ?? true,
  position: Number(r.position ?? 0),
  price: Number(r.products?.price ?? r.base_price ?? 0),
  itbis: !!r.products?.itbis,
  materiales: [...(r.service_type_products ?? [])]
    .sort((a: any, b: any) => (a.position ?? 0) - (b.position ?? 0))
    .filter((m: any) => m.products)
    .map((m: any) => ({
      productId: m.product_id,
      quantity: Number(m.quantity ?? 1),
      name: m.products.name,
      price: Number(m.products.price ?? 0),
      stock: Number(m.products.stock ?? 0),
      tracksStock: m.products.tracks_stock !== false,
      unit: normalizeUnitCode(m.products.unit),
      isActive: m.products.is_active !== false,
    })),
});

export const rowToEquipmentType = (r: any): import('@/lib/types').EquipmentType => ({
  id: r.id,
  name: r.name,
  brandLabel: r.brand_label !== undefined ? r.brand_label : 'Marca',
  modelLabel: r.model_label !== undefined ? r.model_label : 'Modelo',
  serialLabel: r.serial_label !== undefined ? r.serial_label : 'Serie',
  asksPassword: !!r.asks_password,
  staysInShop: r.stays_in_shop ?? true,
  isRepair: r.is_repair ?? true,
  extraFields: Array.isArray(r.extra_fields) ? r.extra_fields : [],
  position: Number(r.position ?? 0),
  isActive: r.is_active ?? true,
});

export const rowToChecklistItem = (r: any): import('@/lib/types').ChecklistItem => ({
  id: r.id,
  equipmentTypeId: r.equipment_type_id ?? undefined,
  label: r.label,
  required: !!r.required,
  requiredQuick: !!r.required_quick,
  position: Number(r.position ?? 0),
  isActive: r.is_active ?? true,
});

export const rowToTallerSettings = (r: any): import('@/lib/types').TallerSettings => ({
  branchId: r.branch_id,
  partsLocationId: r.parts_location_id ?? undefined,
  hidePartsInPos: !!r.hide_parts_in_pos,
  terms: r.terms ?? undefined,
  defaultWarrantyDays: r.default_warranty_days ?? undefined,
  defaultAtCustomer: !!r.default_at_customer,
});

export const rowToStaff = (r: any): import('@/lib/types').Staff => ({
  id: r.id,
  branchId: r.branch_id,
  name: r.name,
  phone: r.phone ?? undefined,
  color: r.color ?? undefined,
  commissionRate: Number(r.commission_rate ?? 0),
  profileId: r.profile_id ?? undefined,
  isActive: r.is_active ?? true,
  position: Number(r.position ?? 0),
});

export const rowToCustomerSubject = (r: any): import('@/lib/types').CustomerSubject => ({
  id: r.id,
  customerId: r.customer_id,
  equipmentTypeId: r.equipment_type_id ?? undefined,
  brand: r.brand ?? undefined,
  model: r.model ?? undefined,
  serial: r.serial ?? undefined,
  details: r.details && typeof r.details === 'object' ? r.details : {},
  notes: r.notes ?? undefined,
  isActive: r.is_active ?? true,
});

export const rowToServiceItem = (r: any): import('@/lib/types').ServiceItem => ({
  id: r.id,
  serviceId: r.service_id,
  kind: r.kind === 'labor' ? 'labor' : 'part',
  serviceTypeId: r.service_type_id ?? undefined,
  product: r.products ? rowToProduct(r.products) : ({ id: r.product_id, name: '' } as any),
  quantity: Number(r.quantity),
  price: Number(r.price),
  cost: Number(r.cost ?? 0),
  staffIds: Array.isArray(r.service_item_staff) ? r.service_item_staff.map((x: any) => x.staff_id) : [],
});

export const rowToServiceEvent = (r: any): import('@/lib/types').ServiceEvent => ({
  id: r.id,
  kind: r.kind,
  fromStatus: r.from_status ?? undefined,
  toStatus: r.to_status ?? undefined,
  fromUser: r.from_user ?? undefined,
  toUser: r.to_user ?? undefined,
  fromStaff: r.from_staff ?? undefined,
  toStaff: r.to_staff ?? undefined,
  note: r.note ?? undefined,
  visibleToCustomer: !!r.visible_to_customer,
  createdBy: r.created_by ?? undefined,
  createdByName: r.created_by_name ?? undefined,
  createdAt: new Date(r.created_at),
});

/** Columnas para leer un caso con su cliente, persona y sucursal. `service_staff`
 *  va por su FK: se nombra siempre para que no sea ambiguo. */
export const SERVICE_SELECT =
  '*, customers(id,name,phone,email,rnc,ncf_type,discount_percentage,credit_balance,loyalty_purchase_count), ' +
  'service_staff!services_staff_id_fkey(id,name,profile_id), branches(name)';

export const rowToService = (r: any): import('@/lib/types').Service => ({
  id: r.id,
  number: Number(r.number ?? 0),
  branchId: r.branch_id,
  branchName: r.branches?.name ?? '',
  customerId: r.customer_id ?? undefined,
  customer: r.customers ? rowToCustomer(r.customers) : undefined,
  serviceTypeId: r.service_type_id ?? undefined,
  serviceType: r.service_types ? rowToServiceType(r.service_types) : undefined,
  staff: r.service_staff ? {
    id: r.service_staff.id,
    name: r.service_staff.name,
    profileId: r.service_staff.profile_id ?? undefined,
  } : undefined,
  description: r.description ?? '',
  status: r.status,
  laborPrice: Number(r.labor_price ?? 0),
  partsTotal: Number(r.parts_total ?? 0),
  total: Number(r.total ?? 0),
  paymentStatus: r.payment_status === 'paid' ? 'paid' : 'pending',
  amountPaid: Number(r.amount_paid ?? 0),
  saleId: r.sale_id ?? undefined,
  createdAt: new Date(r.created_at),
  completedAt: r.completed_at ? new Date(r.completed_at) : undefined,
  equipmentTypeId: r.equipment_type_id ?? undefined,
  equipmentBrand: r.equipment_brand ?? undefined,
  equipmentModel: r.equipment_model ?? undefined,
  equipmentSerial: r.equipment_serial ?? undefined,
  equipmentPassword: r.equipment_password ?? undefined,
  equipmentDetails: r.equipment_details && typeof r.equipment_details === 'object' ? r.equipment_details : {},
  accessories: r.accessories ?? undefined,
  intakeChecklist: Array.isArray(r.intake_checklist)
    ? r.intake_checklist.map((c: any) => ({ itemId: c.item_id, label: c.label, answer: c.answer, note: c.note ?? undefined }))
    : [],
  diagnosis: r.diagnosis ?? undefined,
  broughtByName: r.brought_by_name ?? undefined,
  broughtByPhone: r.brought_by_phone ?? undefined,
  receivedBy: r.received_by ?? undefined,
  receivedByName: r.received_by_name ?? undefined,
  estimate: r.estimate != null ? Number(r.estimate) : undefined,
  promisedAt: r.promised_at ? new Date(r.promised_at) : undefined,
  isQuick: !!r.is_quick,
  staysInShop: r.stays_in_shop ?? true,
  isRepair: r.is_repair ?? true,
  atCustomer: r.at_customer ?? false,
  serviceAddress: r.service_address ?? undefined,
  staffId: r.staff_id ?? undefined,
  subjectId: r.subject_id ?? undefined,
  statusChangedAt: new Date(r.status_changed_at ?? r.created_at),
  readyAt: r.ready_at ? new Date(r.ready_at) : undefined,
  deliveredAt: r.delivered_at ? new Date(r.delivered_at) : undefined,
  deliveredBy: r.delivered_by ?? undefined,
  deliveredByName: r.delivered_by_name ?? undefined,
  pickedUpByName: r.picked_up_by_name ?? undefined,
  outcome: r.outcome ?? undefined,
  trackingCode: r.tracking_code ?? '',
  warrantyOfServiceId: r.warranty_of_service_id ?? undefined,
  warrantySaleId: r.warranty_sale_id ?? undefined,
  warrantyUntil: r.warranty_until ?? undefined,
  items: r.service_items ? r.service_items.map(rowToServiceItem) : undefined,
});

/** Copia de los chequeos tal como se guarda en services.intake_checklist. */
export const checklistToRow = (answers: import('@/lib/types').ChecklistAnswer[]) =>
  answers.map((a) => ({ item_id: a.itemId, label: a.label, answer: a.answer, note: a.note?.trim() || null }));

// ---------- Préstamos (dominio independiente de ventas/financiamiento) ----------
export const rowToLoanInstallment = (r: any): LoanInstallment => ({
  id: r.id,
  loanId: r.loan_id,
  number: Number(r.installment_number),
  dueDate: r.due_date,
  amount: Number(r.amount),
  paidAmount: Number(r.paid_amount),
  lateFeePaid: Number(r.late_fee_paid),
  status: r.status,
  paidAt: r.paid_at ?? undefined,
});

export const rowToLoanPayment = (r: any): LoanPayment => ({
  id: r.id,
  loanId: r.loan_id,
  customerId: r.customer_id,
  amount: Number(r.amount),
  lateFeePaid: Number(r.late_fee_paid ?? 0),
  method: r.method,
  reference: r.reference ?? undefined,
  notes: r.notes ?? undefined,
  userName: r.user_name ?? undefined,
  date: new Date(r.date),
  branchId: r.branch_id ?? undefined,
  voidedAt: r.voided_at ? new Date(r.voided_at) : undefined,
  voidedByName: r.voided_by_name ?? undefined,
  voidReason: r.void_reason ?? undefined,
});

export const rowToLoan = (r: any): Loan => ({
  id: r.id,
  companyId: r.company_id,
  branchId: r.branch_id,
  customerId: r.customer_id,
  customer: r.customers ? rowToCustomer(r.customers) : undefined,
  principal: Number(r.principal),
  interestRate: Number(r.interest_rate),
  installmentsCount: Number(r.installments_count),
  paymentFrequency: r.payment_frequency ?? 'monthly',
  totalWithInterest: Number(r.total_with_interest),
  amountPaid: Number(r.amount_paid),
  status: r.status,
  refinancedFromId: r.refinanced_from_id ?? undefined,
  carriedOverAmount: Number(r.carried_over_amount ?? 0),
  firstDueDate: r.first_due_date ?? undefined,
  disbursementMethod: r.disbursement_method ?? undefined,
  disbursementReference: r.disbursement_reference ?? undefined,
  writtenOffAmount: r.written_off_amount != null ? Number(r.written_off_amount) : undefined,
  notes: r.notes ?? undefined,
  userName: r.user_name ?? undefined,
  createdAt: new Date(r.created_at),
  // Política congelada al desembolsar. null = préstamo anterior a la mora
  // configurable: se deja undefined para que la herencia la haga el `??` de
  // resolveLateFeePolicy, igual que con los overrides de sucursal.
  lateFeeRate: r.late_fee_rate != null ? Number(r.late_fee_rate) : undefined,
  lateFeeMode: r.late_fee_mode ?? undefined,
  lateFeeGraceDays: r.late_fee_grace_days != null ? Number(r.late_fee_grace_days) : undefined,
  lateFeeMaxRate: r.late_fee_max_rate != null ? Number(r.late_fee_max_rate) : undefined,
  installments: (r.loan_installments ?? [])
    .map(rowToLoanInstallment)
    .sort((a: LoanInstallment, b: LoanInstallment) => a.number - b.number),
});

export const loanToRow = (l: {
  branchId: string; customerId: string; principal: number; interestRate: number;
  installmentsCount: number; paymentFrequency: string; notes?: string; userName?: string;
  disbursementMethod?: string; disbursementReference?: string;
}) => ({
  branch_id: l.branchId,
  customer_id: l.customerId,
  principal: l.principal,
  interest_rate: l.interestRate,
  installments_count: l.installmentsCount,
  payment_frequency: l.paymentFrequency,
  notes: l.notes ?? null,
  user_name: l.userName ?? null,
  disbursement_method: l.disbursementMethod ?? null,
  disbursement_reference: l.disbursementReference ?? null,
});

export const rowToLoanPaymentResult = (r: any): LoanPaymentResult => ({
  paymentId: r.payment_id,
  amount: Number(r.amount),
  lateFeePaid: Number(r.late_fee_paid ?? 0),
  principalPaid: Number(r.principal_paid ?? 0),
  remainingBalance: Number(r.remaining_balance ?? 0),
  installmentsPaid: Number(r.installments_paid ?? 0),
  installmentsTotal: Number(r.installments_total ?? 0),
});

// ---------- Caja ----------
export const rowToCajaMovement = (r: any): CajaMovement => ({
  id: r.id,
  sessionId: r.session_id,
  type: r.type,
  amount: Number(r.amount),
  reason: r.reason ?? undefined,
  createdByName: r.created_by_name ?? undefined,
  createdAt: new Date(r.created_at),
});

export const rowToCajaSession = (r: any): CajaSession => ({
  id: r.id,
  branchId: r.branch_id,
  branchName: r.branches?.name ?? undefined,
  status: r.status,
  openingAmount: Number(r.opening_amount),
  openedByName: r.opened_by_name ?? undefined,
  openedAt: new Date(r.opened_at),
  closedByName: r.closed_by_name ?? undefined,
  closedAt: r.closed_at ? new Date(r.closed_at) : undefined,
  closingAmountDeclared: r.closing_amount_declared != null ? Number(r.closing_amount_declared) : undefined,
  closingAmountExpected: r.closing_amount_expected != null ? Number(r.closing_amount_expected) : undefined,
  difference: r.difference != null ? Number(r.difference) : undefined,
  notes: r.notes ?? undefined,
  breakdown: r.breakdown ?? undefined,
  movements: (r.caja_movements ?? []).map(rowToCajaMovement),
});

export const rowToCajaCloseResult = (r: any): CajaCloseResult => ({
  sessionId: r.session_id,
  openingAmount: Number(r.opening_amount ?? 0),
  expected: Number(r.expected ?? 0),
  declared: Number(r.declared ?? 0),
  difference: Number(r.difference ?? 0),
});

// ---------- Suscripción ----------
export const rowToSubscriptionPayment = (r: any): SubscriptionPayment => ({
  id: r.id,
  companyId: r.company_id,
  amount: Number(r.amount),
  paidAt: r.paid_at,
  method: r.method,
  reference: r.reference ?? undefined,
  periodStart: r.period_start ?? undefined,
  periodEnd: r.period_end ?? undefined,
  planName: r.plan_name ?? undefined,
  notes: r.notes ?? undefined,
  recordedByName: r.recorded_by_name ?? undefined,
  createdAt: new Date(r.created_at),
  invoiceNumber: r.invoice_number ?? undefined,
  invoiceIssuer: r.invoice_issuer
    ? {
        legalName: r.invoice_issuer.legal_name ?? 'SellAlleS',
        rnc: r.invoice_issuer.rnc ?? undefined,
        address: r.invoice_issuer.address ?? undefined,
        phone: r.invoice_issuer.phone ?? undefined,
        email: r.invoice_issuer.email ?? undefined,
        notes: r.invoice_issuer.notes ?? undefined,
      }
    : undefined,
  invoiceCustomer: r.invoice_customer
    ? {
        name: r.invoice_customer.name ?? '',
        rnc: r.invoice_customer.rnc ?? undefined,
        address: r.invoice_customer.address ?? undefined,
        phone: r.invoice_customer.phone ?? undefined,
        email: r.invoice_customer.email ?? undefined,
      }
    : undefined,
  invoiceItbis: Number(r.invoice_itbis ?? 0),
});


// ---------- Motopréstamos: vehículos ----------
const numOrUndef = (x: any) => (x != null ? Number(x) : undefined);

export const rowToVehicleType = (r: any): VehicleType => ({
  id: r.id,
  name: r.name,
  extraFields: Array.isArray(r.extra_fields) ? r.extra_fields : [],
  position: Number(r.position ?? 0),
  isActive: r.is_active ?? true,
});

export const rowToVehicle = (r: any): Vehicle => ({
  id: r.id,
  branchId: r.branch_id,
  vehicleTypeId: r.vehicle_type_id ?? undefined,
  origin: r.origin,
  productId: r.product_id ?? undefined,
  productName: r.products?.name ?? undefined,
  productPrice: numOrUndef(r.products?.price),
  customerId: r.customer_id ?? undefined,
  customerName: r.customers?.name ?? undefined,
  customerPhone: r.customers?.phone ?? undefined,
  saleId: r.sale_id ?? undefined,
  brand: r.brand ?? undefined,
  model: r.model ?? undefined,
  year: r.year ?? undefined,
  color: r.color ?? undefined,
  chassis: r.chassis ?? undefined,
  engineNumber: r.engine_number ?? undefined,
  plate: r.plate ?? undefined,
  registrationNumber: r.registration_number ?? undefined,
  cc: r.cc ?? undefined,
  extra: r.extra ?? {},
  condition: r.condition ?? 'nuevo',
  cost: numOrUndef(r.cost),
  price: numOrUndef(r.price),
  status: r.status,
  registrationStatus: r.registration_status ?? 'no_aplica',
  registrationLocation: r.registration_location ?? undefined,
  registrationSince: r.registration_since ? new Date(r.registration_since) : undefined,
  loanId: r.loan_id ?? undefined,
  registrationDeliveredTo: r.registration_delivered_to ?? undefined,
  registrationDeliveredDoc: r.registration_delivered_doc ?? undefined,
  registrationDeliveredAt: r.registration_delivered_at ? new Date(r.registration_delivered_at) : undefined,
  registrationDeliveredByName: r.registration_delivered_by_name ?? undefined,
  notes: r.notes ?? undefined,
  createdByName: r.created_by_name ?? undefined,
  createdAt: new Date(r.created_at),
  updatedAt: new Date(r.updated_at ?? r.created_at),
});

const textoVehiculo = (s: string) => s.trim() || null;

/** Solo los campos que el usuario puede escribir; estado, venta y dueño los pone la base. */
export const vehicleToRow = (v: Partial<Vehicle>) => ({
  ...(v.vehicleTypeId !== undefined ? { vehicle_type_id: v.vehicleTypeId || null } : {}),
  ...(v.brand !== undefined ? { brand: textoVehiculo(v.brand) } : {}),
  ...(v.model !== undefined ? { model: textoVehiculo(v.model) } : {}),
  ...(v.year !== undefined ? { year: v.year || null } : {}),
  ...(v.color !== undefined ? { color: textoVehiculo(v.color) } : {}),
  ...(v.chassis !== undefined ? { chassis: textoVehiculo(v.chassis) } : {}),
  ...(v.engineNumber !== undefined ? { engine_number: textoVehiculo(v.engineNumber) } : {}),
  ...(v.plate !== undefined ? { plate: textoVehiculo(v.plate) } : {}),
  ...(v.registrationNumber !== undefined ? { registration_number: textoVehiculo(v.registrationNumber) } : {}),
  ...(v.cc !== undefined ? { cc: textoVehiculo(v.cc) } : {}),
  ...(v.extra !== undefined ? { extra: v.extra } : {}),
  ...(v.condition !== undefined ? { condition: v.condition } : {}),
  ...(v.cost !== undefined ? { cost: v.cost } : {}),
  ...(v.price !== undefined ? { price: v.price } : {}),
  ...(v.registrationLocation !== undefined ? { registration_location: textoVehiculo(v.registrationLocation) } : {}),
  ...(v.notes !== undefined ? { notes: textoVehiculo(v.notes) } : {}),
});

export const rowToVehicleRecovery = (r: any): VehicleRecovery => ({
  id: r.id,
  branchId: r.branch_id,
  vehicleId: r.vehicle_id,
  kind: r.kind,
  saleId: r.sale_id ?? undefined,
  loanId: r.loan_id ?? undefined,
  status: r.status,
  recoveredOn: r.recovered_on,
  reason: r.reason ?? undefined,
  conditionNote: r.condition_note ?? undefined,
  debtAtRecovery: numOrUndef(r.debt_at_recovery),
  reentryValue: numOrUndef(r.reentry_value),
  writtenOff: Number(r.written_off ?? 0),
  refunded: Number(r.refunded ?? 0),
  refundMethod: r.refund_method ?? undefined,
  liquidationMode: r.liquidation_mode ?? undefined,
  proceeds: numOrUndef(r.proceeds),
  applied: numOrUndef(r.applied),
  shortfallAction: r.shortfall_action ?? undefined,
  paymentId: r.payment_id ?? undefined,
  note: r.note ?? undefined,
  createdByName: r.created_by_name ?? undefined,
  createdAt: new Date(r.created_at),
  closedAt: r.closed_at ? new Date(r.closed_at) : undefined,
});

export const rowToVehicleEvent = (r: any): VehicleEvent => ({
  id: r.id,
  kind: r.kind,
  fromStatus: r.from_status ?? undefined,
  toStatus: r.to_status ?? undefined,
  note: r.note ?? undefined,
  saleId: r.sale_id ?? undefined,
  loanId: r.loan_id ?? undefined,
  createdByName: r.created_by_name ?? undefined,
  createdAt: new Date(r.created_at),
});

// ---------- Motopréstamos: ajustes ----------
export const MOTOS_SETTINGS_DEFAULT: MotosSettings = {
  custodyFinancedSale: true, custodyCashSale: false, custodyLoan: true, requireGuarantor: false,
};

export const rowToMotosSettings = (r: any): MotosSettings => (r ? {
  custodyFinancedSale: r.custody_financed_sale ?? true,
  custodyCashSale: r.custody_cash_sale ?? false,
  custodyLoan: r.custody_loan ?? true,
  requireGuarantor: r.require_guarantor ?? false,
  contractSale: r.contract_sale ?? undefined,
  contractLoan: r.contract_loan ?? undefined,
  whatsappReminder: r.whatsapp_reminder ?? undefined,
  whatsappReceipt: r.whatsapp_receipt ?? undefined,
} : { ...MOTOS_SETTINGS_DEFAULT });

/** Solo lo que viene; un contrato en '' o null vuelve al texto base. */
export const motosSettingsToRow = (p: Partial<MotosSettings>) => ({
  ...(p.custodyFinancedSale !== undefined ? { custody_financed_sale: p.custodyFinancedSale } : {}),
  ...(p.custodyCashSale !== undefined ? { custody_cash_sale: p.custodyCashSale } : {}),
  ...(p.custodyLoan !== undefined ? { custody_loan: p.custodyLoan } : {}),
  ...(p.requireGuarantor !== undefined ? { require_guarantor: p.requireGuarantor } : {}),
  ...('contractSale' in p ? { contract_sale: p.contractSale?.trim() || null } : {}),
  ...('contractLoan' in p ? { contract_loan: p.contractLoan?.trim() || null } : {}),
  // Vacío o igual al texto base no se guarda: si el base mejora, le llega a quien no lo cambió.
  ...('whatsappReminder' in p ? { whatsapp_reminder: plantillaParaGuardar(p.whatsappReminder, AVISO_BASE) } : {}),
  ...('whatsappReceipt' in p ? { whatsapp_receipt: plantillaParaGuardar(p.whatsappReceipt, RECIBO_BASE) } : {}),
});

// ---------- Cobranza en la calle (Motopréstamos 3A) ----------
const num = (v: any) => Number(v ?? 0);
const opcional = (v: any) => (v == null ? undefined : v);

export const rowToCobrador = (r: any): Cobrador => ({
  id: r.id, branchId: r.branch_id, profileId: r.profile_id,
  name: r.profiles?.name ?? 'Sin nombre', isActive: r.is_active !== false,
});

export const rowToAsignacion = (r: any): AsignacionDeCartera => ({
  id: r.id, branchId: r.branch_id, customerId: r.customer_id, collectorId: r.collector_id, orden: r.visit_order ?? 0,
});

export const rowToVisita = (r: any): VisitaDeCobro => ({
  id: r.id, branchId: r.branch_id, customerId: r.customer_id, collectorId: opcional(r.collector_id),
  outcome: r.outcome, promiseDate: opcional(r.promise_date),
  promiseAmount: r.promise_amount == null ? undefined : num(r.promise_amount),
  note: opcional(r.note), paymentId: opcional(r.payment_id), createdByName: opcional(r.created_by_name),
  createdAt: r.created_at,
});

export const rowToAbonoDeCobrador = (tipo: 'prestamo' | 'venta', r: any): AbonoDeCobrador => ({
  id: r.id, tipo, collectorId: r.collector_id, customerId: r.customer_id,
  cuentaId: opcional(tipo === 'prestamo' ? r.loan_id : r.sale_id),
  amount: num(r.amount), method: r.method, date: r.date, enCalle: !!r.en_calle,
  settlementId: opcional(r.settlement_id), voided: r.voided_at != null,
});

export const rowToEntrega = (r: any): EntregaDeCobrador => ({
  id: r.id, collectorId: r.collector_id, expected: num(r.expected), received: num(r.received),
  difference: num(r.difference), note: opcional(r.note), receivedByName: opcional(r.received_by_name),
  cajaMovementId: opcional(r.caja_movement_id), createdAt: r.created_at,
});

// ---------- Restaurante ----------
export const rowToRestaurantSettings = (r: any): RestaurantSettings => ({
  branchId: r.branch_id,
  chargeMode: r.charge_mode,
  usesTables: !!r.uses_tables,
  orderTypes: r.order_types ?? ['counter', 'takeout'],
  waiterCommission: !!r.waiter_commission,
  warnMinutes: Number(r.warn_minutes),
  lateMinutes: Number(r.late_minutes),
  tipEnabled: !!(r.tip_enabled ?? false),
  tipOrderTypes: r.tip_order_types ?? ['table'],
  tipIncluded: !!(r.tip_included ?? false),
  qrEnabled: !!(r.qr_enabled ?? false),
});

/** Lo que valen sin fila de restaurant_settings (los mismos de la tabla). */
export const defaultRestaurantSettings = (branchId: string): RestaurantSettings => ({
  branchId,
  chargeMode: 'upfront',
  usesTables: false,
  orderTypes: ['counter', 'takeout'],
  waiterCommission: false,
  warnMinutes: 10,
  lateMinutes: 20,
  tipEnabled: false,
  tipOrderTypes: ['table'],
  tipIncluded: false,
  qrEnabled: false,
});

export const rowToRestaurantZone = (r: any): RestaurantZone => ({
  id: r.id, branchId: r.branch_id, name: r.name, position: Number(r.position ?? 0),
});

export const rowToRestaurantPlace = (r: any): RestaurantPlace => ({
  id: r.id, branchId: r.branch_id, zoneId: r.zone_id ?? null, name: r.name,
  kind: r.kind, isActive: r.is_active !== false, position: Number(r.position ?? 0),
  qrCode: r.qr_code ?? '',
});

export const rowToRestaurantStation = (r: any): RestaurantStation => ({
  id: r.id, branchId: r.branch_id, name: r.name, isActive: r.is_active !== false, position: Number(r.position ?? 0),
});

export const rowToRestaurantStaff = (r: any): RestaurantStaff => ({
  id: r.id, branchId: r.branch_id, name: r.name, phone: r.phone ?? undefined,
  commissionRate: r.commission_rate != null ? Number(r.commission_rate) : null,
  profileId: r.profile_id ?? null, isActive: r.is_active !== false, position: Number(r.position ?? 0),
});

/** El pedido con sus ventas, sus montos (y lo devuelto de ellos) y sus líneas de platos:
 *  lo que hace falta para saber lo pagado y lo que falta de cada plato. */
export const PEDIDO_CON_VENTAS =
  '*, sales(id, ncf, created_at, cancelled_at, subtotal, itbis_amount, propina_legal, total, ' +
  'returned_total, returned_subtotal, returned_itbis, returned_propina, ' +
  'sale_items(id, restaurant_item_id, quantity, returned_quantity))';

/** `sales` llega de un embed inverso (restaurant_orders → sales) y sale en `ventas`, por
 *  fecha y con las anuladas: una venta por parte cobrada. Los montos (`totals`) vienen si
 *  el embed trae `total`, y las líneas (`lineas`, solo las que son platos del pedido) si
 *  trae `sale_items`; `PEDIDO_CON_VENTAS` trae las dos cosas. */
export const rowToRestaurantOrder = (r: any): RestaurantOrder => {
  const ventas: any[] = Array.isArray(r.sales) ? r.sales : r.sales ? [r.sales] : [];
  const orden = [...ventas].sort((a, b) => String(a.created_at ?? '').localeCompare(String(b.created_at ?? '')));
  const ventasMapeadas: RestaurantOrderSale[] = orden.map((s) => ({
    id: s.id,
    createdAt: new Date(s.created_at),
    cancelled: !!s.cancelled_at,
    ncf: s.ncf ?? null,
    totals: s.total != null ? {
      subtotal: Number(s.subtotal), itbisAmount: Number(s.itbis_amount),
      propinaLegal: Number(s.propina_legal ?? 0), total: Number(s.total),
    } : undefined,
    // Lo devuelto de la venta (4C), que `sumaDeVentas` resta de `totals`.
    devuelto: s.total != null ? {
      subtotal: Number(s.returned_subtotal ?? 0), itbisAmount: Number(s.returned_itbis ?? 0),
      propinaLegal: Number(s.returned_propina ?? 0), total: Number(s.returned_total ?? 0),
    } : undefined,
    lineas: Array.isArray(s.sale_items)
      ? s.sale_items.filter((i: any) => i.restaurant_item_id)
        .map((i: any) => ({
          itemId: i.restaurant_item_id as string, quantity: Number(i.quantity),
          saleItemId: i.id as string | undefined, returnedQuantity: Number(i.returned_quantity ?? 0),
        }))
      : undefined,
  }));
  return {
    id: r.id,
    branchId: r.branch_id,
    number: Number(r.number),
    businessDate: r.business_date,
    placeId: r.place_id ?? null,
    orderType: r.order_type,
    customerName: r.customer_name ?? undefined,
    customerPhone: r.customer_phone ?? undefined,
    staffId: r.staff_id ?? null,
    commissionRate: r.commission_rate != null ? Number(r.commission_rate) : null,
    status: r.status,
    notes: r.notes ?? undefined,
    createdAt: new Date(r.created_at),
    paidAt: r.paid_at ? new Date(r.paid_at) : undefined,
    tipWaived: !!(r.tip_waived ?? false),
    tipWaivedReason: r.tip_waived_reason ?? undefined,
    ventas: ventasMapeadas,
    joinedPlaceIds: r.joined_place_ids ?? [],
    mergedInto: r.merged_into ?? null,
    cancelReason: r.cancel_reason ?? undefined,
  };
};

/** El plato con lo de su producto que hace falta para calcular la cuenta (`PrecioDeLista`). */
export const PLATO_CON_PRECIO = '*, products(price, itbis, wholesale_price, wholesale_min_quantity)';

export const rowToRestaurantOrderItem = (r: any): RestaurantOrderItem => ({
  id: r.id,
  orderId: r.order_id,
  productId: r.product_id,
  name: r.name,
  quantity: Number(r.quantity),
  unitPrice: Number(r.unit_price),
  product: r.products ? {
    price: Number(r.products.price),
    itbis: !!r.products.itbis,
    wholesalePrice: r.products.wholesale_price != null ? Number(r.products.wholesale_price) : undefined,
    wholesaleMinQuantity: r.products.wholesale_min_quantity != null ? Number(r.products.wholesale_min_quantity) : undefined,
  } : undefined,
  options: Array.isArray(r.options) ? r.options.map((o: any) => ({
    groupName: o.groupName, optionId: o.optionId, name: o.name,
    priceDelta: Number(o.priceDelta ?? 0), stationId: o.stationId ?? null,
  })) : [],
  note: r.note ?? undefined,
  hold: !!r.hold,
  status: r.status,
  sentAt: r.sent_at ? new Date(r.sent_at) : undefined,
  readyAt: r.ready_at ? new Date(r.ready_at) : undefined,
  deliveredAt: r.delivered_at ? new Date(r.delivered_at) : undefined,
  cancelReason: r.cancel_reason ?? undefined,
});

export const rowToKitchenTicket = (r: any): KitchenTicket => ({
  id: r.id,
  itemId: r.item_id,
  orderId: r.order_id,
  stationId: r.station_id ?? null,
  parts: r.parts ?? [],
  status: r.status,
  sentAt: new Date(r.sent_at),
  readyAt: r.ready_at ? new Date(r.ready_at) : undefined,
});

const byPosition = (a: { position: number }, b: { position: number }) => a.position - b.position;

/** Grupo con sus opciones (`product_options` embebido), ordenados por posición. */
export const rowToOptionGroup = (r: any): OptionGroup => ({
  id: r.id,
  productId: r.product_id,
  name: r.name,
  minSelect: Number(r.min_select),
  maxSelect: Number(r.max_select),
  position: Number(r.position ?? 0),
  options: ((r.product_options ?? []) as any[]).map((o): ProductOption => ({
    id: o.id,
    groupId: o.group_id ?? r.id,
    name: o.name,
    priceDelta: Number(o.price_delta ?? 0),
    isAvailable: o.is_available !== false,
    soldOutOn: o.sold_out_on ?? null,
    stationId: o.station_id ?? null,
    position: Number(o.position ?? 0),
  })).sort(byPosition),
});

export const rowToRestaurantQrRequest = (r: any): RestaurantQrRequest => ({
  id: r.id,
  branchId: r.branch_id,
  placeId: r.place_id,
  kind: r.kind,
  lines: (Array.isArray(r.lines) ? r.lines : []).map((l: any) => ({
    productId: l.productId,
    cantidad: Number(l.cantidad),
    opciones: Array.isArray(l.opciones) ? l.opciones : [],
    nota: l.nota ?? null,
    nombre: l.nombre ?? '',
  })),
  customerName: r.customer_name ?? null,
  note: r.note ?? null,
  status: r.status,
  orderId: r.order_id ?? null,
  createdAt: r.created_at,
});

// ---------- Hotel ----------
const hora = (v: string) => v.slice(0, 5); // la base la da 'HH:MM:SS'

export const rowToHotelSettings = (r: any): HotelSettings => ({
  branchId: r.branch_id,
  rentsNightly: !!r.rents_nightly,
  rentsHourly: !!r.rents_hourly,
  checkinTime: hora(r.checkin_time ?? '15:00'),
  checkoutTime: hora(r.checkout_time),
  nightCutoff: hora(r.night_cutoff),
  chargeNightly: r.charge_nightly,
  chargeHourly: r.charge_hourly,
  overtimeHourly: !!r.overtime_hourly,
  overtimeNightly: !!r.overtime_nightly,
  graceMinutes: Number(r.grace_minutes),
  warnMinutes: Number(r.warn_minutes),
  guestRequiredNightly: !!r.guest_required_nightly,
  guestRequiredHourly: !!r.guest_required_hourly,
  housekeeping: !!r.housekeeping,
});
export const hotelSettingsToRow = (s: HotelSettings) => ({
  branch_id: s.branchId,
  rents_nightly: s.rentsNightly,
  rents_hourly: s.rentsHourly,
  checkin_time: s.checkinTime,
  checkout_time: s.checkoutTime,
  night_cutoff: s.nightCutoff,
  charge_nightly: s.chargeNightly,
  charge_hourly: s.chargeHourly,
  overtime_hourly: s.overtimeHourly,
  overtime_nightly: s.overtimeNightly,
  grace_minutes: s.graceMinutes,
  warn_minutes: s.warnMinutes,
  guest_required_nightly: s.guestRequiredNightly,
  guest_required_hourly: s.guestRequiredHourly,
  housekeeping: s.housekeeping,
});

/** Lo que valen sin fila de hotel_settings (los mismos de la tabla). */
export const defaultHotelSettings = (branchId: string): HotelSettings => ({
  branchId,
  rentsNightly: true,
  rentsHourly: true,
  checkinTime: '15:00',
  checkoutTime: '13:00',
  nightCutoff: '06:00',
  chargeNightly: 'checkout',
  chargeHourly: 'checkin',
  overtimeHourly: false,
  overtimeNightly: false,
  graceMinutes: 15,
  warnMinutes: 15,
  guestRequiredNightly: true,
  guestRequiredHourly: false,
  housekeeping: true,
});

export const rowToHotelRoomType = (r: any): HotelRoomType => ({
  id: r.id, name: r.name, description: opcional(r.description),
  capacity: r.capacity != null ? Number(r.capacity) : null,
  position: num(r.position), isActive: r.is_active !== false,
});

/** Una habitación con el nombre de quien la marcó lista, o un renglón de la bitácora con el
 *  de quien lo hizo. */
export const HOTEL_CON_QUIEN = '*, profiles(name)';
export const rowToHotelRoom = (r: any): HotelRoom => ({
  id: r.id, typeId: r.type_id, name: r.name, floor: opcional(r.floor),
  position: num(r.position), isActive: r.is_active !== false, status: r.status,
  outOfServiceReason: opcional(r.out_of_service_reason),
  cleanedAt: r.cleaned_at ? new Date(r.cleaned_at) : undefined,
  cleanedBy: opcional(r.profiles?.name),
});

/** La tarifa con el ITBIS, que vive en su artículo. */
export const TARIFA_CON_ITBIS = '*, products(itbis)';
export const rowToHotelRate = (r: any): HotelRate => ({
  id: r.id, roomTypeId: r.room_type_id, productId: r.product_id, name: r.name, kind: r.kind,
  price: Number(r.price),
  hours: r.hours != null ? Number(r.hours) : null,
  extraHourPrice: r.extra_hour_price != null ? Number(r.extra_hour_price) : null,
  checkoutTime: r.checkout_time ? hora(r.checkout_time) : null,
  itbis: !!r.products?.itbis,
  isActive: r.is_active !== false, position: num(r.position),
});

export const rowToHotelStay = (r: any): HotelStay => ({
  id: r.id, branchId: r.branch_id, number: Number(r.number), roomId: r.room_id,
  rateId: r.rate_id, rateName: r.rate_name, kind: r.kind,
  unitPrice: Number(r.unit_price),
  extraHourPrice: r.extra_hour_price != null ? Number(r.extra_hour_price) : null,
  chargesOvertime: !!r.charges_overtime,
  status: r.status,
  checkedInAt: new Date(r.checked_in_at),
  expectedOutAt: new Date(r.expected_out_at),
  checkedOutAt: r.checked_out_at ? new Date(r.checked_out_at) : undefined,
  guest: {
    name: opcional(r.guest_name), docType: opcional(r.guest_doc_type), doc: opcional(r.guest_doc),
    nationality: opcional(r.guest_nationality), phone: opcional(r.guest_phone), plate: opcional(r.guest_plate),
    companions: r.companions ?? [],
  },
  customerId: r.customer_id ?? null,
  notes: opcional(r.notes),
  unpaidAmount: r.unpaid_amount != null ? Number(r.unpaid_amount) : null,
  closedReason: opcional(r.closed_reason),
});

export { rowToHotelReservation } from '@/lib/hotel-reservas';

export const rowToHotelBlock = (r: any): HotelBlock => ({
  id: r.id, roomId: r.room_id, startsOn: r.starts_on, endsOn: r.ends_on, reason: r.reason,
  removedAt: r.removed_at ? new Date(r.removed_at) : undefined,
});

/** `p_guest` de las RPC. Es el formulario completo: lo que no viene queda vacío. */
export const hotelGuestToRow = (g: HotelGuest) => ({
  name: g.name, doc_type: g.docType, doc: g.doc, nationality: g.nationality,
  phone: g.phone, plate: g.plate, companions: g.companions,
});

export const rowToSaldoDeEstadia = (r: any): SaldoDeEstadia => ({
  stayId: r.stay_id, roomName: r.room_name, number: Number(r.number), guestName: opcional(r.guest_name),
  status: r.status, pending: Number(r.pending), overpaid: Number(r.overpaid), extraRunning: !!r.extra_running,
});

/** Se lee con `HOTEL_CON_QUIEN`. */
export const rowToHotelLog = (r: any): HotelLogEntry => ({
  id: r.id, stayId: r.stay_id, action: r.action, isReduction: !!r.is_reduction,
  amountBefore: Number(r.amount_before), amountAfter: Number(r.amount_after),
  reason: opcional(r.reason), details: r.details ?? {},
  userName: opcional(r.profiles?.name), createdAt: new Date(r.created_at),
});
