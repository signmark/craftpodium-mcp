#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const child = spawn(process.execPath, [join(root, 'dist', 'hosted.js')], {
  stdio: 'inherit',
  env: {
    PORT: '18096',
    HOST: '127.0.0.1',
    CP_CLIPS_URL: 'http://127.0.0.1:18095',
    TRUST_PROXY: '1',
    ...process.env,
  },
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => child.kill(sig));
}
child.on('exit', code => process.exit(code ?? 0));
