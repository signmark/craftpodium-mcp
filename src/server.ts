import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema, type Tool } from '@modelcontextprotocol/sdk/types.js';
import type { ZodType, ZodTypeDef } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';
import {
  MAX_INPUT, assertInputBudget, auditSchema, ibanSchema, taxSchema, vatSchema, invoiceSchema, ndaSchema,
  paymentSchema, cronSchema, jsonTypesSchema, csvDiffSchema, utmSchema, contrastSchema,
  clipsCreateSchema, clipsJobStatusSchema,
} from './schemas.js';
import * as tools from './tools/index.js';

export const serverInfo = { name: 'craftpodium-mcp', version: '0.1.0' };
export const maxMessageBytes = MAX_INPUT + 8_192;

function defineTool<Args>(description: string, schema: ZodType<Args, ZodTypeDef, unknown>, run: (args: Args) => unknown) {
  const json = zodToJsonSchema(schema, { $refStrategy: 'none' });
  if (!('type' in json) || json.type !== 'object' || !('properties' in json)) {
    throw new Error('Tool input schema must be a JSON Schema object with properties');
  }
  const inputSchema: Tool['inputSchema'] = { ...json, required: json.required ?? [] };
  return {
    description,
    inputSchema,
    call(value: unknown) {
      const parsed = schema.safeParse(value);
      if (!parsed.success) {
        const firstIssue = parsed.error.issues[0];
        throw new Error(`${firstIssue.path.join('.') || 'arguments'}: ${firstIssue.message}`);
      }
      return run(parsed.data);
    },
  };
}

const registry = {
  audit_invoice_lines: defineTool('Audit invoice math, duplicates, tax and contracted unit rates.', auditSchema, tools.auditInvoice),
  validate_iban: defineTool('Check an IBAN and normalize its formatting.', ibanSchema, args => tools.validateIban(args.iban)),
  validate_tax_id: defineTool('Check a Russian tax identifier or country-specific EU VAT format.', taxSchema, args => tools.validateTaxId(args.value, args.country)),
  calculate_vat_and_margin: defineTool('Calculate inclusive or exclusive VAT, margin, markup and break-even units.', vatSchema, tools.vatMargin),
  generate_invoice_document: defineTool('Generate invoice HTML, Markdown and structured data.', invoiceSchema, tools.invoice),
  generate_nda_document: defineTool('Generate an English or Russian mutual or unilateral NDA draft.', ndaSchema, tools.nda),
  build_payment_qr_payload: defineTool('Build an EPC SEPA or GOST R 56042-2014 payment QR payload.', paymentSchema, tools.paymentQr),
  explain_cron_schedule: defineTool('Explain a five-field UTC cron expression and find its next runs.', cronSchema, tools.cron),
  json_to_typescript: defineTool('Infer TypeScript declarations from a sample JSON value.', jsonTypesSchema, tools.jsonTypes),
  diff_structured_csv: defineTool('Compare CSV rows and optionally report keyed cell changes.', csvDiffSchema, tools.csvDiff),
  build_utm_url: defineTool('Add campaign parameters to an HTTP or HTTPS URL.', utmSchema, tools.utm),
  check_wcag_contrast: defineTool('Calculate WCAG contrast and text thresholds for two colors.', contrastSchema, tools.contrast),
  clips_create_job: defineTool('Create a vertical 9:16 clipping job on clips.craftpodium.com from a YouTube URL.', clipsCreateSchema, args => tools.clipsCreateJob(args)),
  clips_job_status: defineTool('Check the processing phase, clips and outputs of a clips.craftpodium.com job.', clipsJobStatusSchema, args => tools.clipsJobStatus(args)),
};

export const names = Object.keys(registry) as (keyof typeof registry)[];

export function listTools(): Tool[] {
  return names.map(name => ({
    name, description: registry[name].description, inputSchema: registry[name].inputSchema,
  }));
}

export function call(name: string, args: unknown): unknown {
  if (!Object.hasOwn(registry, name)) throw new Error('Unknown tool');
  assertInputBudget(args);
  return registry[name as keyof typeof registry].call(args);
}

export function makeServer(): Server {
  const server = new Server(serverInfo, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: listTools() }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    try {
      const result = await Promise.resolve(call(params.name, params.arguments ?? {}));
      return { content: [{ type: 'text', text: JSON.stringify(result) }] };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Tool execution failed';
      return { isError: true, content: [{ type: 'text', text: message }] };
    }
  });
  return server;
}

export async function runStdio(): Promise<void> {
  const transport = new StdioServerTransport(process.stdin, process.stdout, { maxBufferSize: maxMessageBytes });
  await makeServer().connect(transport);
}

export function sendError(response: ServerResponse, status: number, message: string, code = -32000): void {
  response.writeHead(status, { 'Content-Type': 'application/json', Connection: 'close' });
  response.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code, message } }));
}

export class MessageTooLarge extends Error {}

export async function readJson(request: IncomingMessage): Promise<unknown> {
  const declaredBytes = request.headers['content-length'];
  if (declaredBytes !== undefined && Number(declaredBytes) > maxMessageBytes) throw new MessageTooLarge();
  let bytes = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    bytes += buffer.length;
    if (bytes > maxMessageBytes) throw new MessageTooLarge();
    chunks.push(buffer);
  }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, bytes)));
}

export async function runHttp(port = 3100, host = '127.0.0.1') {
  if (host !== '127.0.0.1') throw new Error('HTTP transport must bind to 127.0.0.1');
  if (!Number.isInteger(port) || port < 0 || port > 65_535) throw new Error('Invalid HTTP port');
  const server = createServer({ headersTimeout: 5_000, requestTimeout: 10_000 }, async (request, response) => {
    const address = server.address();
    const boundPort = address && typeof address !== 'string' ? address.port : port;
    const authority = request.headers.host;
    const hosts = boundPort === 80
      ? ['127.0.0.1', 'localhost', '127.0.0.1:80', 'localhost:80']
      : [`127.0.0.1:${boundPort}`, `localhost:${boundPort}`];
    const hostHeaders = request.headersDistinct.host;
    if (!authority || hostHeaders?.length !== 1 || !hosts.includes(authority)) {
      return sendError(response, 421, 'Host not allowed');
    }
    const origin = request.headers.origin;
    if (origin !== undefined && !hosts.some(allowed => origin === `http://${allowed}`)) {
      return sendError(response, 403, 'Origin not allowed');
    }
    if (request.url === '/health' && request.method === 'GET') {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      return response.end('{"status":"ok"}');
    }
    if (request.url !== '/mcp') return sendError(response, 404, 'Not found');
    if (request.method !== 'POST') {
      response.setHeader('Allow', 'POST');
      return sendError(response, 405, 'Method not allowed');
    }
    if (!/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] ?? '')) {
      return sendError(response, 415, 'Use Content-Type: application/json');
    }

    let body: unknown;
    try {
      body = await readJson(request);
    } catch (error) {
      request.resume();
      return error instanceof MessageTooLarge
        ? sendError(response, 413, 'Request exceeds message size limit')
        : sendError(response, 400, 'Invalid JSON body', -32700);
    }

    const mcp = makeServer();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    response.once('close', () => { void mcp.close().catch(() => undefined); });
    try {
      await mcp.connect(transport);
      await transport.handleRequest(request, response, body);
    } catch {
      if (!response.headersSent) sendError(response, 500, 'Internal server error', -32603);
      else if (!response.writableEnded) response.end();
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.removeListener('error', reject);
      resolve();
    });
  });
  return server;
}
