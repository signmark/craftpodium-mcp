export const iban = 'DE89 3704 0044 0532 0130 00';
export const cronStart = '2026-01-01T10:13:59Z';
export const canonicalTools = [
  'audit_invoice_lines', 'validate_iban', 'validate_tax_id', 'calculate_vat_and_margin',
  'generate_invoice_document', 'generate_nda_document', 'build_payment_qr_payload',
  'explain_cron_schedule', 'json_to_typescript', 'diff_structured_csv', 'build_utm_url', 'check_wcag_contrast',
];

export const auditArgs = {
  lines: [
    { name: 'Pick and pack', qty: '2', unitPrice: '12.00', lineTotal: '25.00' },
    { name: 'Pick and pack', qty: '2.00', unitPrice: '12.00', lineTotal: '25.00' },
    { name: 'Storage', qty: '0.50', unitPrice: '10.05', lineTotal: '5.03' },
  ],
  subtotal: '56.00', tax: '6.00', taxRate: '10', grandTotal: '63.00',
  priceList: { 'Pick and pack': '10.00', Storage: '10.10' }, currency: 'EUR',
  invoiceNumbers: [{ number: 'INV-1', grandTotal: '63.00' }, { number: ' inv-1 ', grandTotal: '63.00' }],
};

export const vatArgs = { amount: '122.00', rate: '22', mode: 'inclusive', cost: '50', fixedCosts: '101.00' };
export const gostArgs = {
  scheme: 'ru', name: 'ООО «А & Б»', account: '40702810600110000011',
  bankName: 'АО «Банк»', bic: '044525225', correspAcc: '30101810400000000225',
  amount: '12.01', currency: 'RUB', reference: 'Оплата по счёту № 42',
};

export const samples = {
  audit_invoice_lines: { args: auditArgs, field: 'totalDiscrepancy', expected: '100.39' },
  validate_iban: { args: { iban }, field: 'valid', expected: true },
  validate_tax_id: { args: { value: '500100732259' }, field: 'kind', expected: 'INN' },
  calculate_vat_and_margin: { args: vatArgs, field: 'base', expected: '100.00' },
  generate_invoice_document: {
    args: { number: '1', seller: 'A', buyer: 'B', lines: [{ name: 'Service', qty: '0.50', price: '12.01' }], currency: 'EUR' },
    field: 'totalCents', expected: '601',
  },
  generate_nda_document: {
    args: { partyA: 'A', partyB: 'B', type: 'unilateral', language: 'ru', jurisdiction: 'Грузия', term: 2 },
    field: 'title', expected: 'Одностороннее соглашение о конфиденциальности',
  },
  build_payment_qr_payload: {
    args: { scheme: 'sepa', name: 'A & B', account: iban, amount: '12.01', currency: 'EUR' },
    field: 'payload', expected: 'BCD\n002\n1\nSCT\n\nA & B\nDE89370400440532013000\nEUR12.01',
  },
  explain_cron_schedule: {
    args: { cron: '*/30 * * * *', count: 3, from: cronStart },
    field: 'next', expected: ['2026-01-01T10:30:00.000Z', '2026-01-01T11:00:00.000Z', '2026-01-01T11:30:00.000Z'],
  },
  json_to_typescript: {
    args: { json: '{"ok":true}', name: 'Root' }, field: 'typescript', expected: 'export interface Root {\n  "ok": boolean;\n}\n',
  },
  diff_structured_csv: {
    args: { before: 'id,name\n1,Before\n2,Removed', after: 'name,id\nAfter,1\nAdded,3', key: 'id' },
    field: 'changed', expected: [{ key: '1', before: { id: '1', name: 'Before' }, after: { id: '1', name: 'After' }, fields: ['name'] }],
  },
  build_utm_url: {
    args: { url: 'https://example.test/?utm_source=old#one', params: { utm_source: 'A & B' } },
    field: 'url', expected: 'https://example.test/?utm_source=A+%26+B#one',
  },
  check_wcag_contrast: { args: { foreground: '#000', background: '#ffffff' }, field: 'ratio', expected: 21 },
};
