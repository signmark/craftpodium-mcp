import test from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { call, listTools } from '../dist/server.js';
import { MAX_INPUT, assertInputBudget } from '../dist/schemas.js';
import { parseCents } from '../dist/tools/money.js';
import { auditArgs, canonicalTools, cronStart, gostArgs, iban, samples, vatArgs } from './fixtures.mjs';

test('VAT inclusive and break-even use exact money arithmetic', () => {
  assert.deepEqual(call('calculate_vat_and_margin', vatArgs), {
    base: '100.00', vat: '22.00', gross: '122.00', profit: '50.00',
    marginPercent: 50, markupPercent: 100, breakEvenUnits: 3,
  });
  const loss = call('calculate_vat_and_margin', { ...vatArgs, amount: '1.00', mode: 'exclusive', cost: '2.00' });
  assert.equal(loss.vat, '0.22');
  assert.equal(loss.marginPercent, -100);
  assert.equal(loss.breakEvenUnits, null);
  assert.equal(parseCents('999999999999999,01'), 99999999999999901n);
  for (const invalid of ['1.235', '-1', '+1', '1e3', '.1', '1,234.50', 'NaN', {}, Infinity]) {
    assert.throws(() => parseCents(invalid), /decimal/);
  }
  assert.throws(() => call('calculate_vat_and_margin', { ...vatArgs, amount: '1.235' }), /amount/);
});

test('IBAN MOD-97 and national length', () => {
  assert.deepEqual(call('validate_iban', { iban }), {
    valid: true, normalized: 'DE89370400440532013000', formatted: 'DE89 3704 0044 0532 0130 00',
  });
  assert.equal(call('validate_iban', { iban: 'DE88370400440532013000' }).valid, false);
  assert.equal(call('validate_iban', { iban: iban + '00' }).valid, false);
});

test('tax identifiers enforce both 12-digit INN check digits, Russian IDs and VAT country formats', () => {
  for (const [value, kind] of [
    ['7707083893', 'INN'], ['500100732259', 'INN'], ['1027700132195', 'OGRN'],
    ['304500116000157', 'OGRNIP'], ['770701001', 'KPP'],
  ]) assert.deepEqual(call('validate_tax_id', { value }), { valid: true, kind, normalized: value });
  for (const value of ['7707083894', '500100732250', '500100732269', '1027700132196', '304500116000158', '000000000', 'A7707083893']) {
    assert.equal(call('validate_tax_id', { value }).valid, false, value);
  }
  for (const [country, value, valid] of [
    ['DE', 'DE123456789', true], ['DE', '123456789', true], ['FR', 'DE123456789', false],
    ['AT', 'ATU12345678', true], ['AT', 'AT012345678', false], ['GR', 'EL123456789', true],
    ['NL', 'NL123456789B01', true], ['GB', 'GB123456789', false],
  ]) assert.equal(call('validate_tax_id', { value, country }).valid, valid, `${country} ${value}`);
});

test('invoice audit totals every finding, including underbilling and both duplicate types', () => {
  const result = call('audit_invoice_lines', auditArgs);
  assert.equal(result.totalDiscrepancy, '100.39');
  assert.equal(result.subtotal, '55.03');
  assert.deepEqual(result.breakdown, {
    line_total: { count: 2, total: '2.00' },
    rate_variance: { count: 3, total: '8.02' },
    duplicate_line: { count: 1, total: '25.00' },
    duplicate_invoice_number: { count: 1, total: '63.00' },
    subtotal: { count: 1, total: '0.97' },
    tax: { count: 1, total: '0.40' },
    grand_total: { count: 1, total: '1.00' },
  });
  assert.ok(result.issues.some(issue => issue.unitDelta === '-0.05' && issue.overcharge === '0.00'));
  const incompleteAmounts = call('audit_invoice_lines', { ...auditArgs, invoiceNumbers: ['X', 'x'] });
  assert.equal(incompleteAmounts.issues.find(issue => issue.type === 'duplicate_invoice_number').delta, null);
});

test('invoice HTML escapes customer, item and invoice text', () => {
  const input = {
    ...samples.generate_invoice_document.args,
    number: '<i>1</i>', seller: '<b>Seller</b>', buyer: 'Buyer "A" & B',
    lines: [{ name: '<img src=x onerror=alert(1)>', qty: '0.50', price: '12.01' }],
  };
  const doc = call('generate_invoice_document', input);
  assert.equal(doc.totalCents, '601');
  assert.match(doc.html, /&lt;i&gt;1&lt;\/i&gt;/);
  assert.match(doc.html, /&lt;b&gt;Seller&lt;\/b&gt;/);
  assert.match(doc.html, /Buyer &quot;A&quot; &amp; B/);
  assert.match(doc.html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.doesNotMatch(doc.html, /<img\b/);
  assert.equal(doc.json.lines[0].name, input.lines[0].name);
});

test('NDA honors language, obligations, term, law and penalty', () => {
  const args = { partyA: 'Alice & Co', partyB: 'B', term: 3, jurisdiction: 'England and Wales', penalty: 'EUR 250' };
  const mutual = call('generate_nda_document', { ...args, type: 'mutual', language: 'en' });
  assert.match(mutual.title, /^Mutual/);
  assert.match(mutual.html, /Each party acts as recipient/);
  assert.match(mutual.html, /3 years.*England and Wales/);
  assert.match(mutual.html, /EUR 250/);
  assert.match(mutual.html, /Alice &amp; Co/);
  const unilateral = call('generate_nda_document', { ...args, type: 'unilateral', language: 'ru', jurisdiction: 'Грузия', term: '12 месяцев' });
  assert.match(unilateral.html, /^<article lang="ru">/);
  assert.match(unilateral.html, /Alice &amp; Co раскрывает сведения, а B обязуется/);
  assert.match(unilateral.html, /12 месяцев.*Грузия/);
  assert.match(unilateral.html, /неустойка за нарушение: EUR 250/);
});

test('EPC SEPA and GOST payment fields preserve raw text and cents', () => {
  const sample = samples.build_payment_qr_payload;
  assert.equal(call('build_payment_qr_payload', sample.args).payload, sample.expected);
  const reference = call('build_payment_qr_payload', { ...sample.args, reference: 'Invoice 1 & 2' }).payload.split('\n');
  assert.equal(reference[10], 'Invoice 1 & 2');
  const rf = call('build_payment_qr_payload', { ...sample.args, structuredReference: 'RF18539007547034' }).payload;
  assert.match(rf, /\nRF18539007547034$/);
  const ukIban = 'GB82 WEST 1234 5698 7654 32';
  assert.throws(() => call('build_payment_qr_payload', { ...sample.args, account: ukIban }), /SWIFT BIC/);
  assert.match(call('build_payment_qr_payload', { ...sample.args, account: ukIban, bic: 'WESTGB22' }).payload, /\nWESTGB22\n/);
  assert.throws(() => call('build_payment_qr_payload', { ...sample.args, account: 'DE1' }), /IBAN/);
  assert.throws(() => call('build_payment_qr_payload', { ...sample.args, name: 'Ж'.repeat(70), reference: 'Ж'.repeat(140) }), /331-byte/);
  assert.throws(() => call('build_payment_qr_payload', { ...sample.args, reference: 'line\nline' }), /reference/);
  const gost = call('build_payment_qr_payload', gostArgs).payload;
  assert.equal(gost, 'ST00012|Name=ООО «А & Б»|PersonalAcc=40702810600110000011|BankName=АО «Банк»|BIC=044525225|CorrespAcc=30101810400000000225|Purpose=Оплата по счёту № 42|Sum=1201');
  assert.match(call('build_payment_qr_payload', { ...gostArgs, reference: 'A | B' }).payload, /^ST00012;.*Purpose=A \| B;Sum=1201$/);
  assert.throws(() => call('build_payment_qr_payload', { ...gostArgs, bankName: undefined }), /bankName/);
});

test('cron computes exact 30-minute UTC steps and honors distinct minute and hour fields', () => {
  const { next } = call('explain_cron_schedule', { cron: '*/30 * * * *', count: 5, from: cronStart });
  assert.equal(next[0], '2026-01-01T10:30:00.000Z');
  assert.equal(next.length, 5);
  next.slice(1).forEach((value, index) => assert.equal(Date.parse(value) - Date.parse(next[index]), 30 * 60_000));
  assert.deepEqual(call('explain_cron_schedule', { cron: '10-20/5 6 * * *', count: 2, from: cronStart }).next,
    ['2026-01-02T06:10:00.000Z', '2026-01-02T06:15:00.000Z']);
  assert.equal(call('explain_cron_schedule', { cron: '0 12 29 2 *', count: 1, from: cronStart }).next[0], '2028-02-29T12:00:00.000Z');
  assert.equal(call('explain_cron_schedule', { cron: '0 12 31 1 7', count: 1, from: cronStart }).next[0], '2026-01-04T12:00:00.000Z');
  assert.throws(() => call('explain_cron_schedule', { cron: '0 25 * * *' }), /hour/);
});

test('JSON samples with nested, empty and unusual keys emit valid TypeScript', () => {
  for (const json of ['{"":{"user-id":true},"tags":[]}', '[{"a":1},null,"two"]', 'null']) {
    const { typescript } = call('json_to_typescript', { json, name: 'Root' });
    const output = ts.transpileModule(typescript, { reportDiagnostics: true });
    assert.equal(output.diagnostics.length, 0, typescript);
    assert.match(typescript, /^export (interface|type) Root/);
  }
  assert.throws(() => call('json_to_typescript', { json: '{}', name: 'default' }), /reserved/);
  assert.throws(() => call('json_to_typescript', { json: '{', name: 'Root' }), /Invalid JSON/);
});

test('CSV parses quoted fields, compares row multiplicities and reports keyed changes', () => {
  const { args, expected } = samples.diff_structured_csv;
  const result = call('diff_structured_csv', args);
  assert.deepEqual(result.changed, expected);
  assert.deepEqual(result.added, [{ id: '3', name: 'Added' }]);
  assert.deepEqual(result.removed, [{ id: '2', name: 'Removed' }]);
  assert.deepEqual(call('diff_structured_csv', {
    before: '\ufeffid,notes\r\n1,"line, one\nline ""two"""\r\n1,"line, one\nline ""two"""',
    after: 'id,notes\n1,"line, one\nline ""two"""',
  }).removed, [{ id: '1', notes: 'line, one\nline "two"' }]);
  assert.throws(() => call('diff_structured_csv', { ...args, after: 'id,name\n1,x\n1,y' }), /unique/);
});

test('UTM encodes query values and rejects non-HTTP schemes', () => {
  const { args, expected } = samples.build_utm_url;
  assert.equal(call('build_utm_url', args).url, expected);
  for (const url of ['javascript:alert(1)', 'data:text/plain,x', 'ftp://example.test', '//example.test']) {
    assert.throws(() => call('build_utm_url', { url }), /HTTP/);
  }
});

test('WCAG thresholds use the unrounded contrast ratio', () => {
  assert.deepEqual(call('check_wcag_contrast', { foreground: '#000', background: '#fff' }), {
    ratio: 21, AA: true, AAA: true, largeTextAA: true, largeTextAAA: true,
  });
  const threshold = call('check_wcag_contrast', { foreground: '#777777', background: '#ffffff' });
  assert.equal(threshold.AA, false);
  assert.equal(threshold.largeTextAA, true);
});

test('12 canonical schemas expose actual fields and the server enforces input budgets', () => {
  assert.deepEqual(listTools().map(tool => tool.name), [...canonicalTools, 'clips_create_job', 'clips_job_status']);
  for (const { name, inputSchema } of listTools()) {
    assert.ok(inputSchema.required.length, name);
    assert.ok(!Object.hasOwn(inputSchema.properties, 'input'), name);
    for (const property of inputSchema.required) assert.ok(inputSchema.properties[property]?.description, `${name}.${property}`);
    assert.throws(() => call(name, {}), /Required|Invalid/, name);
  }
  assert.throws(() => call('json_to_typescript', { json: 'x'.repeat(MAX_INPUT + 1) }), /MAX_INPUT/);
  assert.throws(() => call('diff_structured_csv', { before: 'Ж'.repeat(60_000), after: 'Ж'.repeat(60_000) }), /MAX_INPUT/);
  assert.doesNotThrow(() => assertInputBudget('x'.repeat(MAX_INPUT - 2)));
  assert.throws(() => assertInputBudget('x'.repeat(MAX_INPUT - 1)), /MAX_INPUT/);
  let nested = {};
  for (let index = 0; index < 40; index++) nested = { nested };
  assert.throws(() => assertInputBudget(nested), /too complex/);
  assert.throws(() => call('__proto__', {}), /Unknown tool/);
});
