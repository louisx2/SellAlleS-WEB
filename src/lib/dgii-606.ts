// Formato 606 de DGII (compras de bienes y servicios, Norma 07-2018).
// Catálogos oficiales y generación del TXT de envío. El orden de los 23
// campos vive en UN solo lugar (buildInvoiceFields / buildExpenseFields)
// para poder corregirlo barato si el pre-validador de DGII exige un ajuste.
//
// Al 606 entran las facturas de Cuentas por Pagar Y los gastos con datos
// fiscales (NCF + RNC del suplidor): combustible, dieta, compras menores, etc.
// Y los comprobantes de compra (E41) que emite la empresa (lo recibido como parte de pago, y los
// gastos y facturas de personas sin RNC). Sus notas (E34) no van: la DGII pide reportar el E41 por lo
// que quedó de él, o no reportarlo si se anuló completo.
//
// Lo que aquí se da por aceptado o rechazado se comprobó con la Herramienta de Pre-Validación de la
// DGII (4.0.0.9, julio de 2026).

import { format } from 'date-fns';
import { es } from 'date-fns/locale';
import type { ComprobanteCompra, Concepto, OrigenCompra } from '@/lib/comprobante-compra';
import type { Expense, PaymentMethod, SupplierInvoice } from '@/lib/types';

// Casilla 3: tipo de bienes/servicios comprados.
export const EXPENSE_TYPES_606: { code: string; label: string }[] = [
  { code: '01', label: '01 - Gastos de personal' },
  { code: '02', label: '02 - Gastos por trabajos, suministros y servicios' },
  { code: '03', label: '03 - Arrendamientos' },
  { code: '04', label: '04 - Gastos de activos fijos' },
  { code: '05', label: '05 - Gastos de representación' },
  { code: '06', label: '06 - Otras deducciones admitidas' },
  { code: '07', label: '07 - Gastos financieros' },
  { code: '08', label: '08 - Gastos extraordinarios' },
  { code: '09', label: '09 - Compras y gastos que forman parte del costo de venta' },
  { code: '10', label: '10 - Adquisiciones de activos' },
  { code: '11', label: '11 - Gastos de seguros' },
];

// Casilla 17: tipo de retención en ISR.
export const ISR_RETENTION_TYPES_606: { code: string; label: string }[] = [
  { code: '01', label: '01 - Alquileres' },
  { code: '02', label: '02 - Honorarios por servicios' },
  { code: '03', label: '03 - Otras rentas' },
  { code: '04', label: '04 - Rentas presuntas' },
  { code: '05', label: '05 - Intereses pagados a personas jurídicas' },
  { code: '06', label: '06 - Intereses pagados a personas físicas' },
  { code: '07', label: '07 - Retención por proveedores del Estado' },
  { code: '08', label: '08 - Juegos telefónicos' },
];

// Casilla 23: forma de pago.
export const PAYMENT_FORMS_606: { code: string; label: string }[] = [
  { code: '01', label: '01 - Efectivo' },
  { code: '02', label: '02 - Cheque / Transferencia / Depósito' },
  { code: '03', label: '03 - Tarjeta de crédito / débito' },
  { code: '04', label: '04 - Compra a crédito' },
  { code: '05', label: '05 - Permuta' },
  { code: '06', label: '06 - Nota de crédito' },
  { code: '07', label: '07 - Mixto' },
];

// Forma de pago 606 sugerida a partir de cómo se registró la operación.
export const suggestPaymentForm606 = (isCredit: boolean, method?: PaymentMethod): string => {
  if (isCredit) return '04';
  switch (method) {
    case 'cash': return '01';
    case 'transfer': return '02';
    case 'card': return '03';
    default: return '04';
  }
};

const digitsOnly = (s?: string) => (s ?? '').replace(/\D/g, '');
const fmtAmount = (n: number) => (Number.isFinite(n) ? n : 0).toFixed(2);
const fmtDateIso = (iso?: string) => (iso ? iso.replaceAll('-', '') : ''); // yyyy-mm-dd → AAAAMMDD
const fmtDate = (d?: Date) => (d ? format(d, 'yyyyMMdd') : '');

// Cómo entra una factura al 606 de un período (criterio "retención al pagar"):
//  - full: emitida Y pagada en el período → fila completa (base + retención).
//  - base_only: emitida en el período pero aún no pagada (o pagada en otro mes)
//    → base sin fecha de pago ni retención, que esperan al mes del pago.
//  - retention_only: pagada en este período pero emitida en otro → se remite por
//    segunda vez, completa y con su fecha original, como pide el instructivo. La
//    base ya contó en el mes de emisión: en los totales solo suma la retención.
export type InvoiceMode = 'full' | 'base_only' | 'retention_only';

/** purchase_receipt: un E41 que emitió la empresa; purchase_note: la E34 que lo corrige (solo sale en excluidos). */
export type Dgii606Kind = 'invoice' | 'expense' | 'purchase_receipt' | 'purchase_note';

export type Dgii606Row = {
  id: string;
  kind: Dgii606Kind;
  supplierName?: string;
  // Lo que la fila suma en los totales del período, que no siempre es lo que dicen sus casillas.
  /** Base sin ITBIS (bienes + servicios). */
  subtotal: number;
  itbis: number;
  /** ITBIS por adelantar. */
  adelantar: number;
  isr: number;
  /** ITBIS e ISR retenidos. */
  retenido: number;
  total: number;
  /** Presente en facturas: cómo entra al 606 del período. */
  mode?: InvoiceMode;
  /** Los 23 campos del detalle, ya formateados y en orden. */
  fields: string[];
};

export type Dgii606Excluded = {
  id: string;
  kind: Dgii606Kind;
  supplierName?: string;
  total: number;
  reason: string;
};

// Encabezados de las 23 columnas, para el preview y el CSV de revisión.
export const DGII_606_HEADERS = [
  'RNC/Cédula', 'Tipo Id', 'Tipo Bienes/Servicios', 'NCF', 'NCF Modificado',
  'Fecha Comprobante', 'Fecha Pago', 'Monto Servicios', 'Monto Bienes', 'Total Facturado',
  'ITBIS Facturado', 'ITBIS Retenido', 'ITBIS Proporcionalidad', 'ITBIS Llevado al Costo',
  'ITBIS por Adelantar', 'ITBIS Percibido', 'Tipo Retención ISR', 'Retención Renta',
  'ISR Percibido', 'Impuesto Selectivo', 'Otros Impuestos', 'Propina Legal', 'Forma de Pago',
];

const itbisPorAdelantar = (inv: SupplierInvoice) => Math.max(inv.itbisFacturado - inv.itbisLlevadoCosto, 0);

// La factura se considera pagada, como pronto, el día en que se emitió: la DGII
// no acepta una fecha de pago anterior a la del comprobante.
const fechaDePago = (inv: SupplierInvoice): string | undefined =>
  inv.paymentDate && inv.issueDate && inv.paymentDate < inv.issueDate ? inv.issueDate : inv.paymentDate;

// Criterio "retención al pagar": la fecha de pago y las retenciones (casillas 7,
// 12, 17 y 18) solo van en el período del pago. Los montos van siempre: la DGII
// no acepta una retención sin el monto del que sale.
const buildInvoiceFields = (inv: SupplierInvoice, mode: InvoiceMode): string[] => {
  const rnc = digitsOnly(inv.supplier?.rnc);
  const tipoId = rnc.length === 9 ? '1' : '2';
  const withRet = mode !== 'base_only';
  const ret = (n: number) => fmtAmount(withRet ? n : 0);
  return [
    rnc,                                            // 1  RNC o Cédula del suplidor
    tipoId,                                         // 2  1=RNC, 2=Cédula
    inv.expenseType ?? '',                          // 3  Tipo bienes/servicios (01-11)
    digitsOnly(inv.ncf) ? inv.ncf!.trim() : '',     // 4  NCF
    inv.ncfModified?.trim() ?? '',                  // 5  NCF o documento modificado
    fmtDateIso(inv.issueDate),                      // 6  Fecha comprobante AAAAMMDD
    withRet ? fmtDateIso(fechaDePago(inv)) : '',    // 7  Fecha pago (vacío si no se pagó en el período)
    fmtAmount(inv.subtotalServices),                // 8  Monto facturado servicios
    fmtAmount(inv.subtotalGoods),                   // 9  Monto facturado bienes
    fmtAmount(inv.subtotalServices + inv.subtotalGoods), // 10 Total facturado
    fmtAmount(inv.itbisFacturado),                  // 11 ITBIS facturado
    ret(inv.itbisRetenido),                         // 12 ITBIS retenido (período del pago)
    fmtAmount(inv.itbisProporcionalidad),           // 13 ITBIS sujeto a proporcionalidad (Art. 349)
    fmtAmount(inv.itbisLlevadoCosto),               // 14 ITBIS llevado al costo
    fmtAmount(itbisPorAdelantar(inv)),              // 15 ITBIS por adelantar
    '0.00',                                         // 16 ITBIS percibido en compras (régimen no vigente)
    withRet ? (inv.isrRetentionType ?? '') : '',    // 17 Tipo retención ISR (01-08, período del pago)
    ret(inv.isrRetentionAmount),                    // 18 Monto retención renta (período del pago)
    '0.00',                                         // 19 ISR percibido en compras (régimen no vigente)
    fmtAmount(inv.impuestoSelectivo),               // 20 Impuesto selectivo al consumo
    fmtAmount(inv.otrosImpuestos),                  // 21 Otros impuestos/tasas
    fmtAmount(inv.propinaLegal),                    // 22 Monto propina legal
    inv.paymentForm ?? '04',                        // 23 Forma de pago (01-07)
  ];
};

// Un gasto fiscal es un comprobante simple: sin retenciones ni impuestos
// especiales. La base es amount - itbis; bienes o servicios según isGoods.
const buildExpenseFields = (e: Expense): string[] => {
  const rnc = digitsOnly(e.rnc);
  const tipoId = rnc.length === 9 ? '1' : '2';
  const base = Math.max(e.amount - e.itbisAmount, 0);
  return [
    rnc,                                            // 1  RNC o Cédula del suplidor
    tipoId,                                         // 2  1=RNC, 2=Cédula
    e.expenseType ?? '',                            // 3  Tipo bienes/servicios (01-11)
    e.ncf?.trim() ?? '',                            // 4  NCF
    '',                                             // 5  NCF o documento modificado
    fmtDate(e.date),                                // 6  Fecha comprobante AAAAMMDD
    fmtDate(e.date),                                // 7  Fecha pago (el gasto se paga al registrarse)
    fmtAmount(e.isGoods ? 0 : base),                // 8  Monto facturado servicios
    fmtAmount(e.isGoods ? base : 0),                // 9  Monto facturado bienes
    fmtAmount(base),                                // 10 Total facturado
    fmtAmount(e.itbisAmount),                       // 11 ITBIS facturado
    '0.00',                                         // 12 ITBIS retenido
    '0.00',                                         // 13 ITBIS proporcionalidad
    '0.00',                                         // 14 ITBIS llevado al costo
    fmtAmount(e.itbisAmount),                       // 15 ITBIS por adelantar
    '0.00',                                         // 16 ITBIS percibido
    '',                                             // 17 Tipo retención ISR
    '0.00',                                         // 18 Retención renta
    '0.00',                                         // 19 ISR percibido
    '0.00',                                         // 20 Impuesto selectivo
    '0.00',                                         // 21 Otros impuestos
    '0.00',                                         // 22 Propina legal
    e.paymentForm ?? '01',                          // 23 Forma de pago (01-07)
  ];
};

// Casilla 17 de lo que se le paga a una persona sin RNC. La mercancía no lleva retención.
const TIPO_ISR: Record<Concepto, string> = { bien: '', matricula: '04', tecnico: '04', profesional: '02', alquiler: '01' };

const redondear = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/** La parte de la base que va en «servicios» (casilla 8). Un vehículo es un bien, pero la DGII solo
 *  acepta retención de renta sobre esa casilla: si se le retuvo, va ahí, y lo recibido con él no. */
const baseEnServicios = (c: ComprobanteCompra): number => {
  if (c.concepto === 'bien' || (c.concepto === 'matricula' && c.isr <= 0)) return 0;
  const conIsr = c.lineas.filter((l) => l.isr > 0);
  return c.concepto === 'matricula' && conIsr.length ? conIsr.reduce((a, l) => a + l.base, 0) : c.base;
};

/** Lo que queda de un comprobante después de su nota de crédito. */
const montosDeCompra = (c: ComprobanteCompra, nota?: ComprobanteCompra) => {
  const queda = (monto: (d: ComprobanteCompra) => number) => redondear(monto(c) - (nota ? monto(nota) : 0));
  return {
    servicios: queda(baseEnServicios), base: queda((d) => d.base), itbis: queda((d) => d.itbis),
    itbisRetenido: queda((d) => d.itbisRetenido), isr: queda((d) => d.isr), total: queda((d) => d.total),
  };
};

/** El ISR que admite la casilla 18. La DGII no acepta un centavo por encima del porcentaje y en el
 *  medio centavo no siempre redondea hacia arriba, así que ahí se reporta el de abajo. */
const isrReportado = (isr: number, servicios: number, tasa: number): number =>
  tasa > 0 ? Math.min(isr, Math.ceil((Math.round(servicios * 100) * Math.round(tasa * 100)) / 10000 - 0.5) / 100) : isr;

// Siempre es una persona, con su cédula. El ITBIS que la empresa le retiene es el mismo que puede
// adelantar. Aunque sea a crédito, las retenciones van en el mes del comprobante: el ITBIS se debe
// desde que se factura, y el e-CF ya las declara ese mes. Por eso la fecha de pago es la del
// comprobante: la DGII no acepta una anterior, ni una de otro mes, ni retenciones sin ella.
const buildPurchaseFields = (c: ComprobanteCompra, m: ReturnType<typeof montosDeCompra>): string[] => [
  digitsOnly(c.documento),                        // 1  Cédula de la persona
  '2',                                            // 2  1=RNC, 2=Cédula
  c.tipoGasto,                                    // 3  Tipo bienes/servicios (01-11)
  c.ncf ?? '',                                    // 4  NCF
  '',                                             // 5  NCF o documento modificado
  fmtDateIso(c.emitidoEl),                        // 6  Fecha comprobante AAAAMMDD
  fmtDateIso(c.emitidoEl),                        // 7  Fecha pago
  fmtAmount(m.servicios),                         // 8  Monto facturado servicios
  fmtAmount(redondear(m.base - m.servicios)),     // 9  Monto facturado bienes
  fmtAmount(m.base),                              // 10 Total facturado
  fmtAmount(m.itbis),                             // 11 ITBIS facturado
  fmtAmount(m.itbisRetenido),                     // 12 ITBIS retenido
  '0.00',                                         // 13 ITBIS proporcionalidad
  '0.00',                                         // 14 ITBIS llevado al costo
  fmtAmount(m.itbis),                             // 15 ITBIS por adelantar
  '0.00',                                         // 16 ITBIS percibido
  m.isr > 0 ? TIPO_ISR[c.concepto] : '',          // 17 Tipo retención ISR
  fmtAmount(isrReportado(m.isr, m.servicios, c.tasaIsr)), // 18 Retención renta
  '0.00',                                         // 19 ISR percibido
  '0.00',                                         // 20 Impuesto selectivo
  '0.00',                                         // 21 Otros impuestos
  '0.00',                                         // 22 Propina legal
  c.formaPago,                                    // 23 Forma de pago (01-07)
];

const SECCION: Record<OrigenCompra, string> = { venta: 'Recibidos', gasto: 'Gastos', factura: 'Cuentas por Pagar' };

/** Por qué un comprobante con número todavía no se puede reportar. */
const motivoFuera = (c: ComprobanteCompra): string | null => {
  switch (c.ecf?.estado) {
    case 'rechazado': return `La DGII lo rechazó: reemítelo desde ${SECCION[c.origen]}.`;
    case 'error_datos':
    case 'sin_cupo': return `Todavía no ha salido hacia la DGII: resuélvelo desde ${SECCION[c.origen]}.`;
    default: return null;
  }
};

/** Tiene número: se emitió aquí o fuera. */
const conNumero = (c: ComprobanteCompra) => c.status === 'emitido' || c.status === 'externo';

const mesEnLetras = (iso?: string) => (iso ? format(new Date(`${iso}T00:00:00`), "MMMM 'de' yyyy", { locale: es }) : 'otro mes');

// La DGII rechaza el archivo entero si trae una.
const esDeConsumo = (ncf: string) => /^(B02|E32)/i.test(ncf.trim());
const DE_CONSUMO = 'Es una factura de consumo (B02 o E32) y la DGII no las acepta en el 606. Pide una con valor fiscal (B01 o E31) para reportarla.';

/** Separa facturas y gastos fiscales en filas válidas para el 606 del período
 *  y excluidas (con motivo). Los gastos SIN NCF ni se muestran: son gastos
 *  informales que no aplican al 606.
 *
 *  `period` (yyyy-mm) activa el criterio "retención al pagar": la base se
 *  reporta en el mes de emisión y la retención en el mes del pago. Las
 *  facturas ya deben venir pre-filtradas por (emisión ∈ período O pago ∈
 *  período). Sin `period` (''), toda factura entra completa (compat).
 *
 *  `compras`: los comprobantes de compra con su nota dentro; cada uno entra en el
 *  mes en que se emitió, por lo que le dejó la nota, aunque la nota sea de otro mes.
 *  `repetidos`: números que el mismo emisor tiene en dos sitios (el E41 anotado
 *  además a mano en Gastos): se reportarían dos veces. */
export const classify606 = (
  invoices: SupplierInvoice[],
  expenses: Expense[] = [],
  period = '',
  compras: ComprobanteCompra[] = []
): { rows: Dgii606Row[]; excluded: Dgii606Excluded[]; repetidos: string[] } => {
  const rows: Dgii606Row[] = [];
  const excluded: Dgii606Excluded[] = [];

  for (const inv of invoices) {
    // Con su comprobante de compra (E41) vigente entra por él, no por aquí.
    if (inv.compra && ['pendiente', 'emitido', 'externo'].includes(inv.compra.status)) continue;
    const base = {
      id: inv.id, kind: 'invoice' as const, supplierName: inv.supplier?.name, total: inv.total,
    };
    const rnc = digitsOnly(inv.supplier?.rnc);
    const retencion = inv.itbisRetenido + inv.isrRetentionAmount;
    if (!inv.ncf?.trim()) {
      excluded.push({ ...base, reason: 'Sin NCF: no se reporta en el 606.' });
      continue;
    }
    if (esDeConsumo(inv.ncf)) {
      excluded.push({ ...base, reason: DE_CONSUMO });
      continue;
    }
    if (rnc.length !== 9 && rnc.length !== 11) {
      excluded.push({ ...base, reason: 'El suplidor no tiene un RNC (9 dígitos) o cédula (11 dígitos) válido.' });
      continue;
    }
    if (!inv.expenseType) {
      excluded.push({ ...base, reason: 'Falta el tipo de bienes/servicios (casilla 3).' });
      continue;
    }

    // ¿En qué modo entra esta factura al 606 del período?
    const issuedInPeriod = !period || (inv.issueDate ?? '').startsWith(period);
    const paidInPeriod = !!fechaDePago(inv)?.startsWith(period);
    let mode: InvoiceMode;
    if (!period || (issuedInPeriod && paidInPeriod)) {
      mode = 'full';
    } else if (issuedInPeriod) {
      mode = 'base_only';       // emitida este mes; su retención espera al mes del pago
    } else if (paidInPeriod && retencion > 0.005) {
      mode = 'retention_only';  // pagada este mes; la base ya se reportó al emitirse
    } else {
      continue;                 // pagada este mes pero sin retención: nada que reportar aquí
    }

    const withBase = mode !== 'retention_only';
    const withRet = mode !== 'base_only';
    rows.push({
      ...base,
      mode,
      subtotal: withBase ? inv.subtotalGoods + inv.subtotalServices : 0,
      itbis: withBase ? inv.itbisFacturado : 0,
      adelantar: withBase ? itbisPorAdelantar(inv) : 0,
      isr: withRet ? inv.isrRetentionAmount : 0,
      retenido: withRet ? retencion : 0,
      fields: buildInvoiceFields(inv, mode),
    });
  }

  for (const e of expenses) {
    if (!e.ncf?.trim()) continue; // gasto informal: no aplica al 606
    const base = {
      id: e.id, kind: 'expense' as const, supplierName: e.description, total: e.amount,
    };
    const rnc = digitsOnly(e.rnc);
    if (esDeConsumo(e.ncf)) {
      excluded.push({ ...base, reason: DE_CONSUMO });
    } else if (rnc.length !== 9 && rnc.length !== 11) {
      excluded.push({ ...base, reason: 'El gasto tiene NCF pero le falta un RNC (9 dígitos) o cédula (11 dígitos) válido.' });
    } else if (!e.expenseType) {
      excluded.push({ ...base, reason: 'Falta el tipo de bienes/servicios (casilla 3).' });
    } else {
      rows.push({
        ...base,
        subtotal: Math.max(e.amount - e.itbisAmount, 0),
        itbis: e.itbisAmount,
        adelantar: e.itbisAmount,
        isr: 0,
        retenido: 0,
        fields: buildExpenseFields(e),
      });
    }
  }

  for (const c of compras) {
    const deCompra = { id: c.id, kind: 'purchase_receipt' as const, supplierName: c.nombre, total: c.total };
    const { nota } = c;
    const deNota = nota && { id: nota.id, kind: 'purchase_note' as const, supplierName: nota.nombre, total: nota.total };
    const enElMes = (d: ComprobanteCompra) => conNumero(d) && !!d.emitidoEl?.startsWith(period);
    const reasonNota = nota && enElMes(nota) ? motivoFuera(nota) : null;
    if (deNota && reasonNota) excluded.push({ ...deNota, reason: reasonNota });

    const vale = nota && conNumero(nota) && !motivoFuera(nota) ? nota : undefined;
    if (!enElMes(c)) {
      if (deNota && vale && enElMes(vale)) {
        excluded.push({
          ...deNota,
          reason: `Las notas de un comprobante de compra no van en el 606. Esta corrige el ${c.ncf ?? 'comprobante'}, de ${mesEnLetras(c.emitidoEl)}: `
            + `si ya enviaste el 606 de ese mes, bájalo otra vez y envíalo de nuevo.`,
        });
      }
      continue;
    }

    const reason = motivoFuera(c);
    if (reason) { excluded.push({ ...deCompra, reason }); continue; }
    const montos = montosDeCompra(c, vale);
    const reenviar = vale && !enElMes(vale)
      ? ` La nota es de ${mesEnLetras(vale.emitidoEl)}. Si ya enviaste el 606 de este mes, envíalo de nuevo.` : '';
    if (vale && montos.base < 0.005) {
      excluded.push({ ...deCompra, reason: `Lo anuló la nota ${vale.ncf ?? 'de crédito'}: no va ninguno de los dos.${reenviar}` });
      continue;
    }
    if (deNota && vale) {
      excluded.push({
        ...deNota,
        reason: `Las notas de un comprobante de compra no van en el 606: el ${c.ncf ?? 'comprobante'} ya sale con el monto rebajado.${reenviar}`,
      });
    }
    rows.push({
      ...deCompra, total: montos.total, subtotal: montos.base, itbis: montos.itbis, adelantar: montos.itbis,
      isr: montos.isr, retenido: montos.itbisRetenido + montos.isr, fields: buildPurchaseFields(c, montos),
    });
  }

  const vistos = new Map<string, Dgii606Kind>();
  const repetidos = new Set<string>();
  for (const { kind, fields } of rows) {
    const ncf = fields[3].toUpperCase();
    const otro = vistos.get(`${fields[0]}|${ncf}`);
    if (otro && otro !== kind) repetidos.add(ncf);
    vistos.set(`${fields[0]}|${ncf}`, kind);
  }

  return { rows, excluded, repetidos: [...repetidos] };
};

/** Lo que suman las filas en el período. */
export const totales606 = (rows: Dgii606Row[]) => {
  const t = { compras: 0, itbis: 0, retenido: 0, adelantar: 0, itbisRetenido: 0, isrRetenido: 0 };
  for (const r of rows) {
    t.compras += r.subtotal;
    t.itbis += r.itbis;
    t.retenido += r.retenido;
    t.adelantar += r.adelantar;
    t.itbisRetenido += Number(r.fields[11]); // casilla 12
    t.isrRetenido += r.isr;
  }
  return t;
};

/** TXT de envío: cabecera `606|RNC|AAAAMM|cantidad` + un detalle por línea,
 *  separado por pipes, CRLF, sin BOM (formato de la herramienta DGII). */
export const build606Txt = (companyRnc: string, period: string, rows: Dgii606Row[]): string => {
  const header = ['606', digitsOnly(companyRnc), period.replace('-', ''), String(rows.length)].join('|');
  const lines = rows.map((r) => r.fields.join('|'));
  return [header, ...lines].join('\r\n');
};

export const dgii606FileName = (companyRnc: string, period: string) =>
  `DGII_F_606_${digitsOnly(companyRnc)}_${period.replace('-', '')}.txt`;

/** Descarga el TXT plano (sin BOM: el pre-validador de DGII espera ASCII). */
export const download606Txt = (filename: string, content: string) => {
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
};
