// Formato 607 de DGII (ventas de bienes y servicios, Norma 07-2018).
// Catálogos oficiales y generación del TXT de envío. El orden de los 23
// campos vive en UN solo lugar (buildSaleFields / buildCreditNoteFields)
// para poder corregirlo barato si el pre-validador de DGII exige un ajuste.
//
// El 607 reporta las ventas con NCF Y las notas de crédito (B04) del período,
// ambas con montos en positivo: DGII las neta por el tipo de comprobante.
// Por eso las ventas anuladas NO se excluyen — van junto a su nota de crédito.
//
// Lo que NO va en el archivo:
//  - los comprobantes electrónicos (serie E): la DGII ya los recibe al emitirse
//    (Norma 01-20 y Ley 32-23) y el pre-validador los rechaza en cualquier mes;
//  - las facturas de consumo (B02) de menos de RD$250,000 sin ITBIS: se declaran
//    sumadas en el «Resumen General de Facturas de Consumo» de la Oficina Virtual,
//    que lleva TODAS las de consumo, también las grandes que sí van en el archivo.
//
// Lo que aquí se da por aceptado o rechazado se comprobó con la Herramienta de
// Pre-Validación de la DGII (4.0.0.9, julio de 2026).

import { format } from 'date-fns';
import type { CreditNote, Sale } from '@/lib/types';

// Casilla 5: tipo de ingreso. Las ventas del POS son siempre '01'; el
// catálogo completo queda para cuando otra fuente de ingresos lo necesite.
export const INCOME_TYPES_607: { code: string; label: string }[] = [
  { code: '01', label: '01 - Ingresos por operaciones (no financieros)' },
  { code: '02', label: '02 - Ingresos financieros' },
  { code: '03', label: '03 - Ingresos extraordinarios' },
  { code: '04', label: '04 - Ingresos por arrendamientos' },
  { code: '05', label: '05 - Ingresos por venta de activo depreciable' },
  { code: '06', label: '06 - Otros ingresos' },
];

/** Desde este monto sin ITBIS una factura de consumo va en el archivo, y con la cédula del cliente. */
export const TOPE_CONSUMO_607 = 250000;

/** ¿La DGII pide identificar al cliente de esta factura de consumo? El monto es sin ITBIS ni propina. */
export const consumoPideCedula = (subtotal: number): boolean => subtotal >= TOPE_CONSUMO_607;

const digitsOnly = (s?: string) => (s ?? '').replace(/\D/g, '');
const fmtAmount = (n: number) => (Number.isFinite(n) ? n : 0).toFixed(2);
const fmtDate = (d?: Date) => (d ? format(d, 'yyyyMMdd') : '');

export type Dgii607Row = {
  id: string;
  kind: 'sale' | 'credit_note';
  customerName?: string;
  subtotal: number;
  itbis: number;
  total: number;
  date: Date;
  /** Los 23 campos del detalle, ya formateados y en orden. */
  fields: string[];
};

export type Dgii607Excluded = {
  id: string;
  kind: 'sale' | 'credit_note';
  customerName?: string;
  total: number;
  date: Date;
  reason: string;
};

/** Lo que pide el «Resumen General de Facturas de Consumo» de la Oficina Virtual. */
export type ResumenConsumo607 = {
  cantidad: number;
  facturado: number;
  itbis: number;
  propina: number;
  efectivo: number;
  transferencia: number;
  tarjeta: number;
  credito: number;
  permuta: number;
};

// Encabezados de las 23 columnas, para el preview y el CSV de revisión.
export const DGII_607_HEADERS = [
  'RNC/Cédula', 'Tipo Id', 'NCF', 'NCF Modificado', 'Tipo de Ingreso',
  'Fecha Comprobante', 'Fecha Retención', 'Monto Facturado', 'ITBIS Facturado',
  'ITBIS Retenido por Terceros', 'ITBIS Percibido', 'Retención Renta por Terceros',
  'ISR Percibido', 'Impuesto Selectivo', 'Otros Impuestos', 'Propina Legal',
  'Efectivo', 'Cheque/Transferencia', 'Tarjeta', 'Venta a Crédito',
  'Bonos/Certificados', 'Permuta', 'Otras Formas',
];

const esIdentificacion = (rnc: string) => rnc.length === 9 || rnc.length === 11;

// Identificación del cliente (casillas 1-2): vacías solo en la nota de una factura de consumo pequeña.
const idFields = (rnc: string): [string, string] =>
  esIdentificacion(rnc) ? [rnc, rnc.length === 9 ? '1' : '2'] : ['', ''];

const esElectronico = (ncf: string) => /^E/i.test(ncf);
const esDeConsumo = (ncf: string) => /^B02/i.test(ncf);
// Un solo número que la DGII no reconozca hace rechazar el archivo entero.
const esNcfDeVenta = (ncf: string) => /^B(01|02|12|14|15|16)\d{8}$/i.test(ncf);
const esNcfDeNota = (ncf: string) => /^B04\d{8}$/i.test(ncf);

// Desglose de cómo se cobró la venta (casillas 17-23). La suma de las 7
// casillas debe dar el total con ITBIS y propina: en ventas a crédito/financiadas el
// inicial va a su método de cobro y el balance a "Venta a Crédito".
// Lo pagado con artículos recibidos va en Permuta: `amountPaid` lo incluye, así que se resta del dinero.
const paymentBreakdown = (sale: Sale): { cash: number; transfer: number; card: number; credit: number; barter: number } => {
  const barter = Math.min(Math.max(sale.tradeInTotal ?? 0, 0), sale.total);
  const out = { cash: 0, transfer: 0, card: 0, credit: 0, barter };
  // Una venta recuperada (Motopréstamos 4A) queda en 'paid' sin haberse cobrado
  // entera: lo que no se cobró sigue siendo venta a crédito.
  const isCredit = sale.paymentStatus === 'credit' || sale.paymentStatus === 'in_financing' || !!sale.recoveredAt;
  if (!isCredit) {
    if (sale.paymentMethod === 'transfer') out.transfer = sale.total - barter;
    else if (sale.paymentMethod === 'card') out.card = sale.total - barter;
    else out.cash = sale.total - barter;
    return out;
  }
  // Al anular, `amountPaid` baja a cero pero el artículo se facturó como permuta.
  const down = Math.min(Math.max(sale.amountPaid, barter), sale.total);
  const dinero = Math.max(0, down - barter);
  if (dinero > 0) {
    if (sale.downPaymentMethod === 'transfer') out.transfer = dinero;
    else if (sale.downPaymentMethod === 'card') out.card = dinero;
    else out.cash = dinero;
  }
  out.credit = sale.total - down;
  return out;
};

const buildSaleFields = (sale: Sale): string[] => {
  const [rnc, tipoId] = idFields(digitsOnly(sale.customer?.rnc));
  const pay = paymentBreakdown(sale);
  return [
    rnc,                                            // 1  RNC o Cédula del cliente
    tipoId,                                         // 2  1=RNC, 2=Cédula
    sale.ncf?.trim() ?? '',                         // 3  NCF
    '',                                             // 4  NCF modificado (solo notas de crédito/débito)
    '01',                                           // 5  Tipo de ingreso: operaciones
    fmtDate(sale.createdAt),                        // 6  Fecha comprobante AAAAMMDD
    '',                                             // 7  Fecha retención (no aplica en POS)
    fmtAmount(sale.subtotal),                       // 8  Monto facturado (sin ITBIS)
    fmtAmount(sale.itbisAmount),                    // 9  ITBIS facturado
    '0.00',                                         // 10 ITBIS retenido por terceros
    '',                                             // 11 ITBIS percibido (régimen no vigente: ni en cero)
    '0.00',                                         // 12 Retención renta por terceros
    '',                                             // 13 ISR percibido (régimen no vigente: ni en cero)
    '0.00',                                         // 14 Impuesto selectivo al consumo
    '0.00',                                         // 15 Otros impuestos/tasas
    fmtAmount(sale.propinaLegal ?? 0),              // 16 Monto propina legal
    fmtAmount(pay.cash),                            // 17 Efectivo
    fmtAmount(pay.transfer),                        // 18 Cheque / Transferencia / Depósito
    fmtAmount(pay.card),                            // 19 Tarjeta débito/crédito
    fmtAmount(pay.credit),                          // 20 Venta a crédito
    '0.00',                                         // 21 Bonos o certificados de regalo
    fmtAmount(pay.barter),                          // 22 Permuta (artículos recibidos)
    '0.00',                                         // 23 Otras formas de venta
  ];
};

const buildCreditNoteFields = (note: CreditNote): string[] => {
  const [rnc, tipoId] = idFields(digitsOnly(note.customerRnc));
  // La devolución del dinero va en la casilla del método con que se devolvió. La nota
  // de una venta recuperada (Motopréstamos 4B) no devuelve dinero: reversa lo que
  // quedó a crédito, así que va entera en la casilla 20.
  const recuperacion = note.kind === 'recuperacion';
  // El artículo que se le devolvió al cliente: Permuta, como entró.
  const barter = recuperacion ? 0 : Math.min(note.tradeInReturned ?? 0, note.total);
  const dinero = note.total - barter;
  const cash = !recuperacion && (note.refundMethod === 'cash' || !note.refundMethod) ? dinero : 0;
  const transfer = !recuperacion && note.refundMethod === 'transfer' ? dinero : 0;
  const card = !recuperacion && note.refundMethod === 'card' ? dinero : 0;
  const credit = recuperacion ? note.total : 0;
  return [
    rnc,                                            // 1  RNC o Cédula del cliente
    tipoId,                                         // 2  1=RNC, 2=Cédula
    note.ncf?.trim() ?? '',                         // 3  NCF de la nota de crédito (B04)
    note.ncfModified?.trim() ?? '',                 // 4  NCF de la venta que modifica
    '01',                                           // 5  Tipo de ingreso: operaciones
    fmtDate(note.createdAt),                        // 6  Fecha comprobante AAAAMMDD
    '',                                             // 7  Fecha retención
    fmtAmount(note.subtotal),                       // 8  Monto facturado (sin ITBIS)
    fmtAmount(note.itbisAmount),                    // 9  ITBIS facturado
    '0.00', '', '0.00', '', '0.00', '0.00',         // 10-15 (11 y 13, percibidos: vacías)
    fmtAmount(note.propinaLegal ?? 0),              // 16 Monto propina legal
    fmtAmount(cash),                                // 17 Efectivo
    fmtAmount(transfer),                            // 18 Cheque / Transferencia / Depósito
    fmtAmount(card),                                // 19 Tarjeta débito/crédito
    fmtAmount(credit),                              // 20 Venta a crédito
    '0.00',                                         // 21 Bonos o certificados de regalo
    fmtAmount(barter),                              // 22 Permuta
    '0.00',                                         // 23 Otras formas de venta
  ];
};

const NUMERO_MAL = 'El número de comprobante no tiene la forma que pide la DGII (por ejemplo, B0100000012). Revísalo con tu contador.';
const MONTO_CERO = 'El monto está en cero y la DGII no lo acepta.';

const comoArreglarlo = (tieneCliente: boolean) =>
  tieneCliente ? 'Escríbelo en su ficha.' : 'La venta salió sin cliente: revísala con tu contador.';

// Por qué una venta con NCF no puede ir en el archivo; null si va.
const problemaDeVenta = (sale: Sale, ncf: string): string | null => {
  if (!esNcfDeVenta(ncf)) return NUMERO_MAL;
  if (!(sale.subtotal > 0)) return MONTO_CERO;
  if (!esIdentificacion(digitsOnly(sale.customer?.rnc))) {
    const que = esDeConsumo(ncf)
      ? 'Es una factura de consumo de RD$250,000 o más sin ITBIS: la DGII pide el RNC (9 dígitos) o la cédula (11 dígitos) del cliente.'
      : 'Este tipo de comprobante exige el RNC (9 dígitos) o la cédula (11 dígitos) del cliente.';
    return `${que} ${comoArreglarlo(!!sale.customer)}`;
  }
  return null;
};

// Igual para las notas de crédito. La de una factura de consumo va sin importar el monto, y solo
// pide la cédula si la nota misma llega al tope.
const problemaDeNota = (note: CreditNote, ncf: string): string | null => {
  const modifica = note.ncfModified?.trim() ?? '';
  if (!esNcfDeNota(ncf)) return NUMERO_MAL;
  if (!modifica) return 'La nota no dice qué comprobante modifica y la DGII lo exige.';
  if (!esNcfDeVenta(modifica)) return `La nota modifica el comprobante ${modifica}, que la DGII no acepta en una nota B04.`;
  if (!(note.subtotal > 0)) return MONTO_CERO;
  const pideId = !esDeConsumo(modifica) || consumoPideCedula(note.subtotal);
  if (pideId && !esIdentificacion(digitsOnly(note.customerRnc))) {
    return `La nota exige el RNC (9 dígitos) o la cédula (11 dígitos) del cliente. ${comoArreglarlo(!!note.customerName)}`;
  }
  return null;
};

const centavos = (n: number) => Math.round(n * 100) / 100;

export type Clasificacion607 = {
  /** Las líneas del archivo. */
  rows: Dgii607Row[];
  /** Lo que debería ir en el archivo y no puede, con el motivo. */
  excluded: Dgii607Excluded[];
  /** Todas las facturas de consumo (B02) del mes, sumadas como las pide la Oficina Virtual. */
  consumo: ResumenConsumo607;
  /** Comprobantes electrónicos del mes: no van en el 607. */
  electronicos: { ventas: number; notas: number };
  /** Archivo y resumen juntos (sin contar dos veces el consumo grande), menos las notas de crédito. */
  neto: { facturado: number; itbis: number };
};

/** Reparte las ventas y notas de crédito del período: las que van en el archivo del 607, las de
 *  consumo que van sumadas en el resumen, las electrónicas, y las excluidas (con motivo, para
 *  mostrarlas en vez de omitirlas en silencio). */
export const classify607 = (sales: Sale[], creditNotes: CreditNote[] = []): Clasificacion607 => {
  const rows: Dgii607Row[] = [];
  const excluded: Dgii607Excluded[] = [];
  const consumo: ResumenConsumo607 = {
    cantidad: 0, facturado: 0, itbis: 0, propina: 0, efectivo: 0, transferencia: 0, tarjeta: 0, credito: 0, permuta: 0,
  };
  const electronicos = { ventas: 0, notas: 0 };
  const neto = { facturado: 0, itbis: 0 };

  for (const sale of sales) {
    const base = {
      id: sale.id, kind: 'sale' as const, customerName: sale.customer?.name,
      total: sale.total, date: sale.createdAt,
    };
    const ncf = sale.ncf?.trim() ?? '';
    if (!ncf) {
      excluded.push({ ...base, reason: 'Sin NCF: no se reporta en el 607.' });
      continue;
    }
    if (esElectronico(ncf)) {
      electronicos.ventas += 1;
      continue;
    }
    if (esDeConsumo(ncf)) {
      const pay = paymentBreakdown(sale);
      consumo.cantidad += 1;
      consumo.facturado += sale.subtotal;
      consumo.itbis += sale.itbisAmount;
      consumo.propina += sale.propinaLegal ?? 0;
      consumo.efectivo += pay.cash;
      consumo.transferencia += pay.transfer;
      consumo.tarjeta += pay.card;
      consumo.credito += pay.credit;
      consumo.permuta += pay.barter;
      if (!consumoPideCedula(sale.subtotal)) continue;
    }
    const problema = problemaDeVenta(sale, ncf);
    if (problema) {
      excluded.push({ ...base, reason: problema });
      continue;
    }
    rows.push({ ...base, subtotal: sale.subtotal, itbis: sale.itbisAmount, fields: buildSaleFields(sale) });
    if (!esDeConsumo(ncf)) {
      neto.facturado += sale.subtotal;
      neto.itbis += sale.itbisAmount;
    }
  }

  for (const note of creditNotes) {
    const base = {
      id: note.id, kind: 'credit_note' as const, customerName: note.customerName,
      total: note.total, date: note.createdAt,
    };
    const ncf = note.ncf?.trim() ?? '';
    if (!ncf) {
      excluded.push({ ...base, reason: 'Nota de crédito sin NCF (la venta original no llevaba comprobante): no se reporta.' });
      continue;
    }
    if (esElectronico(ncf)) {
      electronicos.notas += 1;
      continue;
    }
    const problema = problemaDeNota(note, ncf);
    if (problema) {
      excluded.push({ ...base, reason: problema });
      continue;
    }
    rows.push({ ...base, subtotal: note.subtotal, itbis: note.itbisAmount, fields: buildCreditNoteFields(note) });
    neto.facturado -= note.subtotal;
    neto.itbis -= note.itbisAmount;
  }

  for (const k of Object.keys(consumo) as (keyof ResumenConsumo607)[]) consumo[k] = centavos(consumo[k]);
  neto.facturado = centavos(neto.facturado + consumo.facturado);
  neto.itbis = centavos(neto.itbis + consumo.itbis);

  return { rows, excluded, consumo, electronicos, neto };
};

/** TXT de envío: cabecera `607|RNC|AAAAMM|cantidad` + un detalle por línea,
 *  separado por pipes, CRLF, sin BOM (formato de la herramienta DGII). */
export const build607Txt = (companyRnc: string, period: string, rows: Dgii607Row[]): string => {
  const header = ['607', digitsOnly(companyRnc), period.replace('-', ''), String(rows.length)].join('|');
  const lines = rows.map((r) => r.fields.join('|'));
  return [header, ...lines].join('\r\n');
};

export const dgii607FileName = (companyRnc: string, period: string) =>
  `DGII_F_607_${digitsOnly(companyRnc)}_${period.replace('-', '')}.txt`;

/** Descarga el TXT plano (sin BOM: el pre-validador de DGII espera ASCII). */
export const download607Txt = (filename: string, content: string) => {
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
};
