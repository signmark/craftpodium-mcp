import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { runHostedHttp } from '../dist/hosted.js';
import { maxMessageBytes } from '../dist/server.js';

function rawReq(port, path, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method, headers, timeout: 5000 }, res => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { text += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text, json: text ? JSON.parse(text) : null }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end(body);
  });
}

const rpcHeaders = {
  'Content-Type': 'application/json',
  Accept: 'application/json, text/event-stream',
};

test('hosted server serves /health, /, OPTIONS, MCP initialize/tools/list/tools/call, and enforces limits', async () => {
  const mockClips = http.createServer(async (req, res) => {
    if (req.method === 'POST' && req.url === '/api/jobs/url') {
      res.writeHead(202, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ jobId: 'abcdef12-1234-4123-8123-1234567890ab', status: 'queued' }));
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ jobId: 'abcdef12-1234-4123-8123-1234567890ab', phase: 'done', clips: [], outputs: [] }));
  });
  await new Promise(r => mockClips.listen(0, '127.0.0.1', r));
  const prevClipsUrl = process.env.CP_CLIPS_URL;
  process.env.CP_CLIPS_URL = `http://127.0.0.1:${mockClips.address().port}`;

  let clock = 1_000_000;
  const hosted = await runHostedHttp({
    port: 0,
    host: '127.0.0.1',
    trustProxy: true,
    mcpPerMin: 20,
    clipsCreatePerHour: 2,
    now: () => clock,
  });
  const port = hosted.address().port;

  try {
    const health = await rawReq(port, '/health');
    assert.equal(health.status, 200);
    assert.equal(health.json.ok, true);
    assert.equal(health.json.toolsCount, 14);
    assert.equal(health.json.clipsEnabled, true);
    assert.equal(health.headers['x-content-type-options'], 'nosniff');

    const root = await rawReq(port, '/');
    assert.equal(root.status, 200);
    assert.equal(root.json.endpoint, '/mcp');
    assert.equal(root.json.tools.length, 14);
    assert.doesNotMatch(root.text, /consulting/i);

    const opt = await rawReq(port, '/mcp', { method: 'OPTIONS', headers: { Origin: 'https://craftpodium.com' } });
    assert.equal(opt.status, 204);
    assert.equal(opt.headers['access-control-allow-origin'], 'https://craftpodium.com');
    assert.equal(opt.headers.vary, 'Origin');

    // Host header DNS-rebinding protection: allow craftpodium.com & mcp.craftpodium.com, reject unknown
    const mainHost = await rawReq(port, '/health', { headers: { Host: 'craftpodium.com' } });
    assert.equal(mainHost.status, 200);
    const mcpHost = await rawReq(port, '/health', { headers: { Host: 'mcp.craftpodium.com' } });
    assert.equal(mcpHost.status, 200);
    const badHost = await rawReq(port, '/health', { headers: { Host: 'evil.example' } });
    assert.equal(badHost.status, 421);

    // Oversize body -> 413
    const tooBig = await rawReq(port, '/mcp', {
      method: 'POST',
      headers: rpcHeaders,
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', pad: 'x'.repeat(maxMessageBytes + 100) }),
    });
    assert.equal(tooBig.status, 413);

    // MCP initialize + tools/list + audit_invoice_lines
    const init = await rawReq(port, '/mcp', {
      method: 'POST',
      headers: rpcHeaders,
      body: JSON.stringify({
        jsonrpc: '2.0', id: 1, method: 'initialize',
        params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } },
      }),
    });
    assert.equal(init.status, 200);

    const list = await rawReq(port, '/mcp', {
      method: 'POST',
      headers: rpcHeaders,
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
    });
    assert.equal(list.status, 200);
    assert.equal(list.json.result.tools.length, 14);

    const audit = await rawReq(port, '/mcp', {
      method: 'POST',
      headers: rpcHeaders,
      body: JSON.stringify({
        jsonrpc: '2.0', id: 3, method: 'tools/call',
        params: {
          name: 'audit_invoice_lines',
          arguments: { lines: [{ name: 'A', qty: '3', unitPrice: '1240', lineTotal: '3720' }], subtotal: '3720', tax: '770', taxRate: '19', grandTotal: '4490' },
        },
      }),
    });
    assert.equal(audit.status, 200);
    assert.equal(JSON.parse(audit.json.result.content[0].text).totalDiscrepancy, '63.20');

    // clips_create_job rate limit (2/hour via X-Forwarded-For) -> 3rd returns 429 + Retry-After
    const createBody = JSON.stringify({
      jsonrpc: '2.0', id: 4, method: 'tools/call',
      params: { name: 'clips_create_job', arguments: { youtubeUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' } },
    });
    const c1 = await rawReq(port, '/mcp', { method: 'POST', headers: { ...rpcHeaders, 'X-Forwarded-For': '203.0.113.10' }, body: createBody });
    const c2 = await rawReq(port, '/mcp', { method: 'POST', headers: { ...rpcHeaders, 'X-Forwarded-For': '203.0.113.10' }, body: createBody });
    const c3 = await rawReq(port, '/mcp', { method: 'POST', headers: { ...rpcHeaders, 'X-Forwarded-For': '203.0.113.10' }, body: createBody });
    assert.equal(c1.status, 200);
    assert.equal(c2.status, 200);
    assert.equal(c3.status, 429);
    assert.ok(Number(c3.headers['retry-after']) >= 1);
  } finally {
    if (prevClipsUrl === undefined) delete process.env.CP_CLIPS_URL;
    else process.env.CP_CLIPS_URL = prevClipsUrl;
    await new Promise(r => hosted.close(r));
    await new Promise(r => mockClips.close(r));
  }
});
