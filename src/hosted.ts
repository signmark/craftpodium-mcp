#!/usr/bin/env node
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { isIP } from 'node:net';
import { fileURLToPath } from 'node:url';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {
  MessageTooLarge, makeServer, names, readJson, sendError, serverInfo,
} from './server.js';

export interface HostedOptions {
  port?: number;
  host?: string;
  trustProxy?: boolean;
  allowedHosts?: string[];
  allowedOrigins?: string[];
  mcpPerMin?: number;
  clipsCreatePerHour?: number;
  now?: () => number;
}

interface RateBucket {
  timestamps: number[];
}

const MAX_RATE_LIMIT_KEYS = 10_000;
const MAX_BATCH_SIZE = 10;

function createRateLimiter(limit: number, windowMs: number, now: () => number) {
  const buckets = new Map<string, RateBucket>();
  const sweep = () => {
    const cutoff = now() - windowMs;
    for (const [key, bucket] of buckets) {
      bucket.timestamps = bucket.timestamps.filter(ts => ts > cutoff);
      if (bucket.timestamps.length === 0) buckets.delete(key);
    }
  };
  const check = (key: string, cost = 1): { allowed: boolean; retryAfterSec: number } => {
    const current = now();
    const cutoff = current - windowMs;
    if (!buckets.has(key) && buckets.size >= MAX_RATE_LIMIT_KEYS) {
      sweep();
      while (buckets.size >= MAX_RATE_LIMIT_KEYS) {
        const oldestKey = buckets.keys().next().value;
        if (oldestKey === undefined) break;
        buckets.delete(oldestKey);
      }
    }
    const bucket = buckets.get(key) ?? { timestamps: [] };
    bucket.timestamps = bucket.timestamps.filter(ts => ts > cutoff);
    if (bucket.timestamps.length + cost > limit) {
      const needed = Math.max(1, bucket.timestamps.length + cost - limit);
      const targetTs = bucket.timestamps[Math.min(needed - 1, bucket.timestamps.length - 1)] ?? current;
      const retryAfterSec = Math.max(1, Math.ceil((targetTs + windowMs - current) / 1000));
      buckets.set(key, bucket);
      return { allowed: false, retryAfterSec };
    }
    for (let i = 0; i < cost; i++) bucket.timestamps.push(current);
    buckets.set(key, bucket);
    return { allowed: true, retryAfterSec: 0 };
  };
  return { check, sweep };
}

const DEFAULT_ALLOWED_ORIGINS = [
  'https://craftpodium.com',
  'https://www.craftpodium.com',
  'https://clips.craftpodium.com',
  'https://mcp.craftpodium.com',
  'http://localhost',
  'http://127.0.0.1',
];

function isAllowedOrigin(origin: string, allowedOrigins: Set<string>): boolean {
  if (allowedOrigins.has(origin)) return true;
  try {
    const parsed = new URL(origin);
    if (parsed.protocol === 'http:' && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')) {
      return allowedOrigins.has(`http://${parsed.hostname}`);
    }
  } catch {
    return false;
  }
  return false;
}

function setSecurityCorsHeaders(response: ServerResponse, allowedOrigin?: string): void {
  response.setHeader('Vary', 'Origin');
  if (allowedOrigin) {
    response.setHeader('Access-Control-Allow-Origin', allowedOrigin);
  }
  response.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  response.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Cache-Control', 'no-store');
}

function clientIp(request: IncomingMessage, trustProxy: boolean): string {
  if (trustProxy) {
    const xff = request.headers['x-forwarded-for'];
    const raw = Array.isArray(xff) ? xff[0] : xff;
    if (raw) {
      const first = raw.split(',')[0]?.trim().slice(0, 64);
      if (first && isIP(first)) return first;
    }
  }
  return (request.socket.remoteAddress || 'unknown').slice(0, 64);
}

function isAllowedHost(authority: string | undefined, hostHeaders: string[] | undefined, allowedHosts: Set<string>): boolean {
  if (!authority || hostHeaders?.length !== 1) return false;
  const hostname = authority.replace(/:\d+$/, '').toLowerCase();
  return allowedHosts.has(hostname);
}

function isValidJsonRpcMessage(item: unknown): boolean {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
  const rec = item as Record<string, unknown>;
  if (rec.jsonrpc !== '2.0') return false;
  if (typeof rec.method === 'string' && rec.method.length > 0) return true;
  return 'result' in rec || 'error' in rec;
}

function countClipsCreateCalls(body: unknown): number {
  const calls = Array.isArray(body) ? body : [body];
  let count = 0;
  for (const item of calls) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    if (rec.method !== 'tools/call') continue;
    const params = rec.params as Record<string, unknown> | undefined;
    if (params?.name === 'clips_create_job') count++;
  }
  return count;
}

export async function runHostedHttp(options: HostedOptions = {}) {
  const port = options.port ?? Number(process.env.PORT ?? 18096);
  const host = options.host ?? process.env.HOST ?? '127.0.0.1';
  const trustProxy = options.trustProxy ?? process.env.TRUST_PROXY === '1';
  const rawAllowed = options.allowedHosts ?? (process.env.ALLOWED_HOSTS
    ? process.env.ALLOWED_HOSTS.split(',').map(s => s.trim().toLowerCase()).filter(Boolean)
    : ['127.0.0.1', 'localhost', 'mcp.craftpodium.com', 'craftpodium.com']);
  const allowedHosts = new Set(rawAllowed);
  const rawOrigins = options.allowedOrigins ?? (process.env.ALLOWED_ORIGINS
    ? process.env.ALLOWED_ORIGINS.split(',').map(s => s.trim()).filter(Boolean)
    : DEFAULT_ALLOWED_ORIGINS);
  const allowedOrigins = new Set(rawOrigins);
  const now = options.now ?? (() => Date.now());
  const mcpLimiter = createRateLimiter(options.mcpPerMin ?? 60, 60_000, now);
  const clipsLimiter = createRateLimiter(options.clipsCreatePerHour ?? 5, 3_600_000, now);

  const sweepTimer = setInterval(() => {
    mcpLimiter.sweep();
    clipsLimiter.sweep();
  }, 60_000);
  sweepTimer.unref?.();

  const server = createServer({ headersTimeout: 10_000, requestTimeout: 30_000 }, async (request, response) => {
    const originHeader = request.headers.origin;
    const originAllowed = originHeader === undefined ? undefined : isAllowedOrigin(originHeader, allowedOrigins);
    if (originAllowed === false) {
      setSecurityCorsHeaders(response);
      return sendError(response, 403, 'Origin not allowed');
    }
    setSecurityCorsHeaders(response, originAllowed ? originHeader : undefined);
    if (!isAllowedHost(request.headers.host, request.headersDistinct.host, allowedHosts)) {
      return sendError(response, 421, 'Host not allowed');
    }
    const urlPath = (request.url || '/').split('?')[0];
    if (request.method === 'OPTIONS') {
      response.writeHead(204);
      return response.end();
    }
    if (urlPath === '/health' && request.method === 'GET') {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      return response.end(JSON.stringify({
        ok: true,
        service: serverInfo.name,
        toolsCount: names.length,
        version: serverInfo.version,
        clipsEnabled: true,
      }));
    }
    if (urlPath === '/' && request.method === 'GET') {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      return response.end(JSON.stringify({
        service: serverInfo.name,
        version: serverInfo.version,
        endpoint: '/mcp',
        docs: 'https://craftpodium.com/en/mcp/',
        tools: names,
      }));
    }
    if (urlPath !== '/mcp') {
      return sendError(response, 404, 'Not found');
    }
    if (request.method !== 'POST' && request.method !== 'GET' && request.method !== 'DELETE') {
      response.setHeader('Allow', 'GET, POST, DELETE, OPTIONS');
      return sendError(response, 405, 'Method not allowed');
    }

    const ip = clientIp(request, trustProxy);
    let body: unknown;
    let opCost = 1;
    if (request.method === 'POST') {
      if (!/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] ?? '')) {
        return sendError(response, 415, 'Use Content-Type: application/json');
      }
      try {
        body = await readJson(request);
      } catch (error) {
        request.resume();
        return error instanceof MessageTooLarge
          ? sendError(response, 413, 'Request exceeds message size limit')
          : sendError(response, 400, 'Invalid JSON body', -32700);
      }
      if (body === null || typeof body !== 'object') {
        return sendError(response, 400, 'Invalid JSON-RPC request', -32600);
      }
      if (Array.isArray(body)) {
        if (body.length === 0 || body.length > MAX_BATCH_SIZE) {
          return sendError(response, 400, 'Invalid JSON-RPC batch size', -32600);
        }
        if (body.some(item => !isValidJsonRpcMessage(item))) {
          return sendError(response, 400, 'Invalid JSON-RPC request', -32600);
        }
        opCost = body.length;
      } else if (!isValidJsonRpcMessage(body)) {
        return sendError(response, 400, 'Invalid JSON-RPC request', -32600);
      }
    }

    const mcpRate = mcpLimiter.check(ip, opCost);
    if (!mcpRate.allowed) {
      response.setHeader('Retry-After', String(mcpRate.retryAfterSec));
      return sendError(response, 429, 'Rate limit exceeded for /mcp');
    }

    if (request.method === 'POST') {
      const clipsCost = countClipsCreateCalls(body);
      if (clipsCost > 0) {
        const clipsRate = clipsLimiter.check(ip, clipsCost);
        if (!clipsRate.allowed) {
          response.setHeader('Retry-After', String(clipsRate.retryAfterSec));
          return sendError(response, 429, 'Rate limit exceeded for clips_create_job');
        }
      }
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

  server.once('close', () => clearInterval(sweepTimer));
  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error) => {
      clearInterval(sweepTimer);
      reject(err);
    };
    server.once('error', onError);
    server.listen(port, host, () => {
      server.removeListener('error', onError);
      resolve();
    });
  });
  return server;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const server = await runHostedHttp();
  const addr = server.address();
  if (addr && typeof addr !== 'string') {
    process.stderr.write(`Craft Podium Hosted MCP listening at http://${addr.address}:${addr.port}/mcp\n`);
  }
  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
