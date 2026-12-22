#!/usr/bin/env node
import { runHttp, runStdio } from './server.js';
if (process.argv.includes('--http'))
    await runHttp(Number(process.argv[process.argv.indexOf('--port') + 1] || 3100), process.argv[process.argv.indexOf('--host') + 1] || '127.0.0.1');
else
    await runStdio();
