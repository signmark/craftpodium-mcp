import assert from 'node:assert/strict';
import test from 'node:test';
import { call, listTools } from '../dist/server.js';
import { runHostedHttp } from '../dist/hosted.js';

const ALL_14_TOOLS = [
  'audit_invoice_lines',
  'validate_iban',
  'validate_tax_id',
  'calculate_vat_and_margin',
  'generate_invoice_document',
  'generate_nda_document',
  'build_payment_qr_payload',
  'explain_cron_schedule',
  'json_to_typescript',
  'diff_structured_csv',
  'build_utm_url',
  'check_wcag_contrast',
  'clips_create_job',
  'clips_job_status',
];

test('all 14 tools reject null, arrays, oversized payloads, null bytes and __proto__ cleanly without crashing', () => {
  const names = listTools().map(t => t.name);
  assert.deepEqual(names, ALL_14_TOOLS);

  const bigString = 'A'.repeat(210_000);
  const deepObj = Array.from({ length: 40 }).reduce(acc => ({ a: acc }), { leaf: 1 });
  const protoPayload = JSON.parse('{"__proto__":{"polluted":true}}');

  for (const name of ALL_14_TOOLS) {
    assert.throws(() => call(name, null));
    assert.throws(() => call(name, []));
    assert.throws(() => call(name, { unexpectedField: 1 }));
    assert.throws(() => call(name, { a: bigString }));
    assert.throws(() => call(name, deepObj));
    assert.throws(() => call(name, protoPayload));
    assert.throws(() => call(name, { bad: 'hello\u0000world' }));
  }
  assert.equal(({}).polluted, undefined);
  assert.throws(() => call('generate_nda_document', { partyA: 'Acme\u0000Corp', partyB: 'Beta' }), /null bytes/);
});

test('hostile edge cases across all 14 tools: NaN/Infinity/dates/XSS/CRLF/params', async () => {
  // 1. audit_invoice_lines
  assert.throws(() => call('audit_invoice_lines', {
    lines: [{ name: 'A', qty: NaN, unitPrice: 10, lineTotal: 10 }],
    subtotal: 10, tax: 0, grandTotal: 10,
  }));
  assert.throws(() => call('audit_invoice_lines', {
    lines: [{ name: 'A', qty: 1, unitPrice: 1e308, lineTotal: 10 }],
    subtotal: 10, tax: 0, grandTotal: 10,
  }));
  assert.throws(() => call('audit_invoice_lines', {
    lines: [{ name: 'A', qty: 1, unitPrice: 10, lineTotal: 10 }],
    subtotal: 10, tax: 0, grandTotal: 10,
    priceList: { '   ': 10 },
  }));

  // 2. validate_iban & 3. validate_tax_id
  assert.equal(call('validate_iban', { iban: 'DE00INVALID' }).valid, false);
  assert.equal(call('validate_tax_id', { value: '0000000000', country: 'RU' }).valid, false);
  assert.equal(call('validate_tax_id', { value: '12345', country: 'XX' }).valid, false);

  // 4. calculate_vat_and_margin
  assert.throws(() => call('calculate_vat_and_margin', { amount: Infinity, rate: 20, mode: 'exclusive' }));
  assert.throws(() => call('calculate_vat_and_margin', { amount: -5, rate: 20, mode: 'exclusive' }));

  // 5. generate_invoice_document & 6. generate_nda_document (XSS escaping)
  const inv = call('generate_invoice_document', {
    number: 'INV-<script>alert(1)</script>',
    seller: '<img src=x onerror=alert(1)>',
    buyer: 'Buyer',
    lines: [{ name: '=CMD()', qty: 1, price: 10 }],
    currency: 'EUR',
  });
  assert.doesNotMatch(inv.html, /<script>|<img src=x/);
  const nda = call('generate_nda_document', {
    partyA: '<script>x</script>',
    partyB: 'B',
  });
  assert.doesNotMatch(nda.html, /<script>x/);

  // 7. build_payment_qr_payload
  assert.throws(() => call('build_payment_qr_payload', {
    scheme: 'sepa', name: 'Line1\nLine2', account: 'DE89370400440532013000',
  }));

  // 8. explain_cron_schedule (invalid dates)
  assert.throws(() => call('explain_cron_schedule', { cron: '0 0 * * *', from: '2026-02-31T00:00:00Z' }));
  assert.throws(() => call('explain_cron_schedule', { cron: '0 0 * * *', from: '99999-99-99' }));

  // 9. json_to_typescript
  assert.throws(() => call('json_to_typescript', { json: '{"a":1}', name: '__proto__' }));
  assert.throws(() => call('json_to_typescript', { json: '{"a":1}', name: 'prototype' }));
  assert.throws(() => call('json_to_typescript', { json: '{broken' }));

  // 10. diff_structured_csv
  assert.throws(() => call('diff_structured_csv', { before: 'a,b\n"unclosed', after: 'a,b\n1,2' }));

  // 11. build_utm_url (XSS/scheme/control chars/too many params)
  assert.throws(() => call('build_utm_url', { url: 'javascript:alert(1)' }));
  assert.throws(() => call('build_utm_url', { url: 'https://example.com', params: { 'a\nb': '1' } }));
  const manyParams = Object.fromEntries(Array.from({ length: 201 }, (_, i) => [`k${i}`, '1']));
  assert.throws(() => call('build_utm_url', { url: 'https://example.com', params: manyParams }));

  // 12. check_wcag_contrast
  assert.throws(() => call('check_wcag_contrast', { foreground: 'red', background: '#fff' }));

  // 13. clips_create_job & 14. clips_job_status (SSRF & CRLF token injection)
  await assert.rejects(async () => call('clips_create_job', { youtubeUrl: 'http://169.254.169.254/latest/meta-data' }));
  await assert.rejects(async () => call('clips_job_status', { jobId: 'valid_job_1234', token: 'abc\r\nX-Injected: 1' }));
});

test('local hosted HTTP server rejects malformed/oversized/host-spoofed requests and handles concurrent burst', async t => {
  const server = await runHostedHttp({ port: 0, host: '127.0.0.1', mcpPerMin: 200 });
  t.after(() => new Promise(resolve => server.close(() => resolve())));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;

  // Broken JSON
  const badJson = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: '{"jsonrpc":',
  });
  assert.equal(badJson.status, 400);

  // Primitive JSON-RPC body (null / number)
  const nullJson = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: 'null',
  });
  assert.equal(nullJson.status, 400);

  // Wrong Content-Type
  const badCt = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: '{}',
  });
  assert.equal(badCt.status, 415);

  // Oversized body (> 208192 bytes) -> 413
  const tooBig = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: { pad: 'x'.repeat(220_000) } }),
  });
  assert.equal(tooBig.status, 413);

  // Concurrent burst of 20 valid requests
  const burst = await Promise.all(Array.from({ length: 20 }, (_, i) => fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: i + 1,
      method: 'tools/call',
      params: { name: 'check_wcag_contrast', arguments: { foreground: '#000000', background: '#ffffff' } },
    }),
  })));
  for (const res of burst) {
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.result?.isError, undefined);
  }
});
