#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { runHttp, runStdio } from './server.js';

try {
  const { values } = parseArgs({
    options: {
      http: { type: 'boolean' },
      host: { type: 'string' },
      port: { type: 'string' },
    },
  });
  if (values.http) {
    if (values.port !== undefined && !/^\d{1,5}$/.test(values.port)) throw new Error('Invalid HTTP port');
    const server = await runHttp(Number(values.port ?? 3100), values.host ?? '127.0.0.1');
    const address = server.address();
    if (address && typeof address !== 'string') {
      process.stderr.write(`Craft Podium MCP listening at http://127.0.0.1:${address.port}/mcp\n`);
    }
  } else {
    if (values.host !== undefined || values.port !== undefined) throw new Error('--host and --port require --http');
    await runStdio();
  }
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
