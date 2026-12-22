import { createServer } from 'node:http';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import * as f from './tools/index.js';
export const names = ['audit_invoice_lines', 'validate_iban', 'validate_tax_id', 'calculate_vat_and_margin', 'generate_invoice_document', 'generate_nda_document', 'build_payment_qr_payload', 'explain_cron_schedule', 'json_to_typescript', 'diff_structured_csv', 'build_utm_url', 'check_wcag_contrast'];
export const schemas = Object.fromEntries(names.map(n => [n, { type: 'object', properties: { input: { type: 'object' } }, description: `Deterministic ${n}`, required: [] }]));
const fn = { audit_invoice_lines: f.auditInvoice, validate_iban: (a) => f.validateIban(a.iban), validate_tax_id: (a) => f.validateTaxId(a.value, a.country), calculate_vat_and_margin: f.vatMargin, generate_invoice_document: f.invoice, generate_nda_document: f.nda, build_payment_qr_payload: f.paymentQr, explain_cron_schedule: f.cron, json_to_typescript: f.jsonTypes, diff_structured_csv: f.csvDiff, build_utm_url: f.utm, check_wcag_contrast: f.contrast };
export function listTools() { return names.map(name => ({ name, description: `Deterministic local ${name}`, inputSchema: schemas[name] })); }
export function call(name, args) { if (!fn[name])
    throw new Error(`Unknown tool ${name}`); return fn[name](args); }
export function makeServer() { const s = new Server({ name: 'craftpodium-mcp', version: '0.2.0' }, { capabilities: { tools: {} } }); s.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: listTools() })); s.setRequestHandler(CallToolRequestSchema, async (req) => { try {
    return { content: [{ type: 'text', text: JSON.stringify(call(req.params.name, req.params.arguments || {})) }] };
}
catch (e) {
    return { isError: true, content: [{ type: 'text', text: String(e) }] };
} }); return s; }
export async function runHttp(port = 3100, host = '127.0.0.1') { const allow = new Set([`${host}:${port}`, host === '127.0.0.1' ? `localhost:${port}` : host]); const server = createServer(async (req, res) => { if (!allow.has(req.headers.host || '')) {
    res.writeHead(421);
    return res.end('invalid host');
} if (req.url === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end('{"status":"ok"}');
} if (req.method !== 'POST') {
    res.writeHead(405);
    return res.end('POST required');
} let body = ''; for await (const chunk of req)
    body += chunk; let msg; try {
    msg = JSON.parse(body);
}
catch {
    res.writeHead(400);
    return res.end('invalid json');
} let result; if (msg.method === 'tools/list')
    result = { tools: listTools() };
else if (msg.method === 'tools/call')
    try {
        result = { content: [{ type: 'text', text: JSON.stringify(call(msg.params?.name, msg.params?.arguments || {})) }] };
    }
    catch (e) {
        result = { isError: true, content: [{ type: 'text', text: String(e) }] };
    }
else if (msg.method === 'initialize')
    result = { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'craftpodium-mcp', version: '0.2.0' } };
else
    result = {}; res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result })); }); return new Promise(resolve => server.listen(port, host, () => resolve())); }
export async function runStdio() { await makeServer().connect(new StdioServerTransport()); }
