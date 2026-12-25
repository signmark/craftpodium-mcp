import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { call, listTools } from '../dist/server.js';
import { assertInputBudget } from '../dist/schemas.js';
import { clipsJobStatus } from '../dist/tools/clips.js';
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
  const ctorPayload = { constructor: { polluted: true } };
  const prototypePayload = { prototype: { polluted: true } };

  for (const name of ALL_14_TOOLS) {
    assert.throws(() => call(name, null));
    assert.throws(() => call(name, []));
    assert.throws(() => call(name, { unexpectedField: 1 }));
    assert.throws(() => call(name, { a: bigString }), /MAX_INPUT/);
    assert.throws(() => call(name, deepObj), /too complex/);
    assert.throws(() => call(name, protoPayload), /Forbidden object key/);
    assert.throws(() => call(name, ctorPayload), /Forbidden object key/);
    assert.throws(() => call(name, prototypePayload), /Forbidden object key/);
    assert.throws(() => call(name, { bad: 'hello\u0000world' }), /null bytes/);
  }
  assert.throws(() => assertInputBudget({ ok: 'hello\u0000world' }), /null bytes/);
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
  // R2: priceList SKU collision (leading/trailing whitespace rejected in both key orders)
  assert.throws(() => call('audit_invoice_lines', {
    lines: [{ name: 'SKU-A', qty: 1, unitPrice: 10, lineTotal: 10 }],
    subtotal: 10, tax: 0, grandTotal: 10,
    priceList: { 'SKU-A': 10, ' SKU-A ': 12 },
  }), /leading or trailing whitespace/);
  assert.throws(() => call('audit_invoice_lines', {
    lines: [{ name: 'SKU-A', qty: 1, unitPrice: 10, lineTotal: 10 }],
    subtotal: 10, tax: 0, grandTotal: 10,
    priceList: { ' SKU-A ': 12, 'SKU-A': 10 },
  }), /leading or trailing whitespace/);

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

  // Empty array [] and invalid JSON-RPC batch [{}] -> 400 / -32600
  const emptyArr = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: '[]',
  });
  assert.equal(emptyArr.status, 400);
  assert.equal((await emptyArr.json()).error?.code, -32600);

  const invalidBatch = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: '[{}]',
  });
  assert.equal(invalidBatch.status, 400);
  assert.equal((await invalidBatch.json()).error?.code, -32600);

  // R4: boolean id and numeric params -> 400 / -32600
  for (const payload of [
    { jsonrpc: '2.0', id: true, method: 'tools/list' },
    { jsonrpc: '2.0', id: 1, method: 'tools/list', params: 123 },
  ]) {
    const res = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify(payload),
    });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error?.code, -32600);
  }

  // OPTIONS preflight allows MCP-Protocol-Version
  const preflight = await fetch(`${base}/mcp`, {
    method: 'OPTIONS',
    headers: {
      Origin: 'https://craftpodium.com',
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'content-type, mcp-protocol-version',
    },
  });
  assert.equal(preflight.status, 204);
  assert.match(preflight.headers.get('access-control-allow-headers') || '', /MCP-Protocol-Version/i);

  // Foreign Origin -> 403 without ACAO
  const evilOrigin = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  assert.equal(evilOrigin.status, 403);
  assert.equal(evilOrigin.headers.get('access-control-allow-origin'), null);

  // Trusted Origin -> 200 with reflected ACAO + Vary: Origin
  const goodOrigin = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Origin: 'https://craftpodium.com',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  assert.equal(goodOrigin.status, 200);
  assert.equal(goodOrigin.headers.get('access-control-allow-origin'), 'https://craftpodium.com');
  assert.match(goodOrigin.headers.get('vary') || '', /Origin/);

  // Absent Origin -> 200 without ACAO
  const noOrigin = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  assert.equal(noOrigin.status, 200);
  assert.equal(noOrigin.headers.get('access-control-allow-origin'), null);

  // Host check -> 421
  const badHost = await new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: '/health', headers: { Host: 'evil.example' } }, res => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    req.end();
  });
  assert.equal(badHost, 421);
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

test('R2: batch rate limit charges per operation & clips upstream bounds/sanitizes errors', async t => {
  const limitedServer = await runHostedHttp({ port: 0, host: '127.0.0.1', mcpPerMin: 5 });
  t.after(() => new Promise(resolve => limitedServer.close(() => resolve())));
  const lPort = limitedServer.address().port;
  const batchCall = (count) => fetch(`http://127.0.0.1:${lPort}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify(Array.from({ length: count }, (_, i) => ({
      jsonrpc: '2.0', id: i + 1, method: 'tools/list',
    }))),
  });
  const firstBatch = await batchCall(4);
  assert.equal(firstBatch.status, 200);
  const secondBatch = await batchCall(2);
  assert.equal(secondBatch.status, 429);

  // R3: exact Retry-After calculation for batch (2 @ t=0, 2 @ t=10s, batch 4 @ t=10s -> Retry-After=60, retry @ t=70s -> 200)
  let clock = 1_000_000;
  const timedServer = await runHostedHttp({ port: 0, host: '127.0.0.1', mcpPerMin: 5, now: () => clock });
  t.after(() => new Promise(resolve => timedServer.close(() => resolve())));
  const tPort = timedServer.address().port;
  const sendTimed = (count) => fetch(`http://127.0.0.1:${tPort}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify(Array.from({ length: count }, (_, i) => ({
      jsonrpc: '2.0', id: i + 1, method: 'tools/list',
    }))),
  });
  assert.equal((await sendTimed(2)).status, 200);
  clock += 10_000;
  assert.equal((await sendTimed(2)).status, 200);
  const blocked = await sendTimed(4);
  assert.equal(blocked.status, 429);
  assert.equal(blocked.headers.get('retry-after'), '60');
  clock += 60_000; // t = 70s
  assert.equal((await sendTimed(4)).status, 200);

  // Clips upstream error sanitization & 64 KB response cap
  let mode = 'html-error';
  const mockClips = http.createServer((_req, res) => {
    if (mode === 'html-error') {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: '<script>alert(1)</script> Error: boom at /app/src/index.ts:10' }));
    } else {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('x'.repeat(70 * 1024));
    }
  });
  await new Promise(r => mockClips.listen(0, '127.0.0.1', r));
  t.after(() => new Promise(r => mockClips.close(() => r())));
  const clipsBase = `http://127.0.0.1:${mockClips.address().port}`;

  await assert.rejects(
    () => clipsJobStatus({ jobId: 'valid_job_1234' }, clipsBase),
    /Clips API error \(500\): Upstream request failed/,
  );
  mode = 'oversize';
  await assert.rejects(
    () => clipsJobStatus({ jobId: 'valid_job_1234' }, clipsBase),
    /exceeds size limit/,
  );
});
