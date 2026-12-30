// Pruebas del Formato 608. Lo que se acepta o se rechaza es lo que hizo la Herramienta de
// Pre-Validación de la DGII (4.0.0.9) con cada caso.
import test from 'node:test';
import assert from 'node:assert/strict';

import { DGII_608_HEADERS, VOID_REASONS_608, build608Txt, problemaDelNcf608 } from '../../src/lib/dgii-608.ts';

const anulado = (extra = {}) => ({
  id: 'a1', ncf: 'B0100000012', voidedDate: '2026-12-10', reasonCode: '04', createdAt: new Date(2026, 11, 10), ...extra,
});

test('el archivo: cabecera y número, fecha y motivo', () => {
  assert.equal(
    build608Txt('1-30-12345-4', '2026-12', [anulado(), anulado({ ncf: 'B0200000003', reasonCode: '10' })]),
    '608|130123454|202612|2\r\nB0100000012|20261210|04\r\nB0200000003|20261210|10',
  );
});

test('la fecha que pide la DGII es la del comprobante', () => assert.equal(DGII_608_HEADERS[1], 'Fecha del Comprobante'));

test('los diez motivos de la DGII, con la pérdida o hurto de talonarios', () => {
  assert.deepEqual(VOID_REASONS_608.map((r) => r.code), ['01', '02', '03', '04', '05', '06', '07', '08', '09', '10']);
  assert.match(VOID_REASONS_608[9].label, /hurto/);
});

test('números que la DGII acepta', () => {
  for (const tipo of ['01', '02', '03', '04', '11', '12', '13', '14', '15', '16', '17']) {
    assert.equal(problemaDelNcf608(`B${tipo}00000012`), null, `B${tipo}`);
  }
  assert.equal(problemaDelNcf608(' b0100000012 '), null);
});

test('números que la DGII rechaza', () => {
  for (const ncf of ['', 'B010000012', 'B010000000012', 'B0500000012', 'B1000000012', 'B9900000012', 'A0100000012']) {
    assert.match(problemaDelNcf608(ncf), /formato/, ncf);
  }
});

test('los electrónicos no van en el 608 y se dice cómo se anulan', () => {
  assert.match(problemaDelNcf608('E310000000012'), /electrónic.*nota de crédito/s);
  assert.match(problemaDelNcf608('e32'), /electrónic/);
});
