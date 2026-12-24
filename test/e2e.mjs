import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { request } from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { canonicalTools, samples } from './fixtures.mjs';

const client = () => new Client({ name: 'craftpodium-e2e', version: '1.0.0' });

function checkTools(listed) {
  assert.deepEqual(listed.tools.map(tool => tool.name), [...canonicalTools, 'clips_create_job', 'clips_job_status']);
  for (const { name, inputSchema } of listed.tools) {
    assert.equal(inputSchema.type, 'object');
    assert.ok(inputSchema.required.length, name);
    assert.ok(!Object.hasOwn(inputSchema.properties, 'input'), name);
    if (samples[name]) {
      for (const field of Object.keys(samples[name].args)) {
        assert.ok(inputSchema.properties[field]?.description, `${name}.${field}`);
      }
    }
  }
}

function checkResult(result, name) {
  const { field, expected } = samples[name];
  assert.ok(!result.isError, `${name}: ${JSON.stringify(result.content)}`);
  assert.equal(result.content[0]?.type, 'text', name);
  assert.deepEqual(JSON.parse(result.content[0].text)[field], expected, name);
}

async function checkClient(transport) {
  const connected = client();
  try {
    await connected.connect(transport);
    assert.equal(connected.getServerVersion()?.name, 'craftpodium-mcp');
    checkTools(await connected.listTools());
    for (const name of canonicalTools) {
      checkResult(await connected.callTool({ name, arguments: samples[name].args }), name);
    }
    const invalid = await connected.callTool({ name: 'validate_iban', arguments: { input: { iban: 'DE1' } } });
    assert.equal(invalid.isError, true);
    const oversized = await connected.callTool({
      name: 'diff_structured_csv',
      arguments: { before: 'Ж'.repeat(50_001), after: 'Ж'.repeat(50_001) },
    });
    assert.equal(oversized.isError, true);
    assert.match(oversized.content[0].text, /MAX_INPUT/);
  } finally {
    await connected.close();
  }
}

async function startHttp() {
  const child = spawn(process.execPath, ['dist/index.js', '--http', '--port', '0'], { stdio: ['ignore', 'pipe', 'pipe'] });
  const closed = once(child, 'close');
  let stderr = '';
  let stdout = '';
  child.stdout.on('data', chunk => { stdout += chunk; });
  try {
    const port = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('HTTP server startup timed out')), 10_000);
      child.stderr.on('data', chunk => {
        stderr += chunk;
        const match = /listening at http:\/\/127\.0\.0\.1:(\d+)\/mcp/.exec(stderr);
        if (match) {
          clearTimeout(timeout);
          resolve(Number(match[1]));
        }
      });
      child.once('error', error => { clearTimeout(timeout); reject(error); });
      child.once('close', code => {
        clearTimeout(timeout);
        reject(new Error(`HTTP server stopped (${code}): ${stderr}`));
      });
    });
    return {
      port,
      async close() {
        child.kill();
        await closed;
        assert.equal(stdout, '');
      },
    };
  } catch (error) {
    child.kill();
    await closed;
    throw error;
  }
}

const rpcHeaders = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
function rawRequest(port, path, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method, headers, timeout: 5000 }, res => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { text += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, json: text ? JSON.parse(text) : null }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('HTTP E2E timeout')));
    req.on('error', reject);
    req.end(body);
  });
}

await checkClient(new StdioClientTransport({ command: process.execPath, args: ['dist/index.js'] }));
console.log('PASS stdio: 12 schemas, result checks for all tools, validation and MAX_INPUT');

const server = await startHttp();
try {
  const { port } = server;
  assert.deepEqual((await rawRequest(port, '/health')).json, { status: 'ok' });
  assert.equal((await rawRequest(port, '/health', { headers: { Host: 'outside.example' } })).status, 421);
  assert.equal((await rawRequest(port, '/mcp', { method: 'POST', headers: { ...rpcHeaders, Host: 'outside.example' } })).status, 421);
  assert.equal((await rawRequest(port, '/mcp', { method: 'POST', headers: { ...rpcHeaders, Origin: 'https://outside.example' } })).status, 403);
  assert.equal((await rawRequest(port, '/mcp')).status, 405);
  assert.equal((await rawRequest(port, '/other', { method: 'POST' })).status, 404);
  assert.equal((await rawRequest(port, '/mcp', { method: 'POST', headers: rpcHeaders, body: '{invalid' })).status, 400);
  const payload = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
    name: 'json_to_typescript', arguments: { json: 'x'.repeat(210_000) },
  } });
  assert.equal((await rawRequest(port, '/mcp', { method: 'POST', headers: rpcHeaders, body: payload })).status, 413);
  assert.equal((await rawRequest(port, '/mcp', {
    method: 'POST', headers: { ...rpcHeaders, 'Content-Length': Buffer.byteLength(payload) }, body: payload,
  })).status, 413);

  let id = 0;
  async function rpc(method, params) {
    const requestId = ++id;
    const result = await rawRequest(port, '/mcp', {
      method: 'POST',
      headers: { ...rpcHeaders, Origin: `http://127.0.0.1:${port}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: requestId, method, params }),
    });
    assert.equal(result.status, 200);
    assert.equal(result.json.id, requestId);
    assert.equal(result.json.jsonrpc, '2.0');
    return result.json;
  }

  const initialized = await rpc('initialize', {
    protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'raw-e2e', version: '1.0.0' },
  });
  assert.equal(initialized.result.serverInfo.name, 'craftpodium-mcp');
  checkTools((await rpc('tools/list')).result);
  checkResult((await rpc('tools/call', { name: 'calculate_vat_and_margin', arguments: samples.calculate_vat_and_margin.args })).result,
    'calculate_vat_and_margin');
  assert.equal((await rpc('unknown/test')).error.code, -32601);

  await checkClient(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`)));
  console.log('PASS Streamable HTTP: real MCP client and JSON-RPC, 12 contracts, health, Host/Origin checks and both HTTP body limits');
} finally {
  await server.close();
}
