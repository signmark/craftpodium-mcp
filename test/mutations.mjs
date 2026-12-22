import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const mutations = [
  ['VAT inclusive divisor', 'finance', '10_000n + rate', '100n + rate', 'VAT inclusive'],
  ['12-digit INN second check', 'identifiers', '&& weightedCheck(normalized, inn12SecondWeights)', '', 'tax identifiers'],
  ['cron minute/hour swap', 'dev', '(hour * 60 + minute)', '(minute * 60 + hour)', 'cron computes'],
  ['IBAN MOD-97', 'identifiers', 'isoMod97(iban.slice(4) + iban.slice(0, 4)) === 1', 'isoMod97(iban.slice(4) + iban.slice(0, 4)) === 2', 'IBAN MOD-97'],
  ['invoice HTML escape', 'documents', 'escapeHtml(row.name)', 'row.name', 'invoice HTML'],
];

const directory = await mkdtemp(join(tmpdir(), 'craftpodium-mcp-mutations-'));
function run(args) {
  const result = spawnSync(process.execPath, args, { cwd: directory, encoding: 'utf8', timeout: 60_000 });
  if (result.error) throw result.error;
  return { status: result.status, log: result.stdout + result.stderr };
}

function build() {
  const result = run([join(root, 'node_modules/typescript/bin/tsc')]);
  assert.equal(result.status, 0, result.log);
}

function verify({ status, log }, expected) {
  assert.equal(status, expected, log);
  assert.match(log, expected ? /^not ok 1 /m : /^ok 1 /m);
  if (expected) assert.match(log, /AssertionError/);
}

try {
  for (const entry of ['src', 'test', 'package.json', 'tsconfig.json']) {
    await cp(join(root, entry), join(directory, entry), { recursive: true });
  }
  await symlink(join(root, 'node_modules'), join(directory, 'node_modules'), 'junction');
  for (const [label, module, from, to, testName] of mutations) {
    const file = join(directory, 'src/tools', module + '.ts');
    const original = await readFile(file, 'utf8');
    assert.equal(original.split(from).length, 2, label);
    const testArgs = ['--test', '--test-reporter=tap', '--test-name-pattern', testName, 'test/tools.test.js'];
    await writeFile(file, original.replace(from, to));
    build();
    verify(run(testArgs), 1);
    await writeFile(file, original);
    build();
    verify(run(testArgs), 0);
    console.log(`RED → GREEN: ${label}`);
  }
} finally {
  await rm(directory, { recursive: true, force: true });
}
