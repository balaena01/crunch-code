import { spawnSync } from 'node:child_process';
import { closeSync, mkdirSync, mkdtempSync, openSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const help = `Usage: node run-isolated.mjs <check|server|orch> --scratch <absolute-path>

Run from the repository root. Pass the existing Crunch Code scratch folder (must be outside the repository).
Each run saves test.log and exit-code.txt in its own scratch subfolder.`;

const tests = new Map([
  ['check', ['scripts/check.js']],
  ['server', ['scripts/server-test.js']],
  ['orch', ['scripts/server-test.js', '--orch']],
]);
const [test, option, scratch, ...extra] = process.argv.slice(2);
if (test === '--help' || test === '-h') {
  console.log(help);
  process.exit(0);
}

const args = tests.get(test);
if (!args || option !== '--scratch' || !scratch || !path.isAbsolute(scratch) || extra.length) {
  console.error(help);
  process.exit(2);
}

const realOrResolve = (p) => { try { return realpathSync(path.resolve(p)); } catch { return path.resolve(p); } };
const cmp = (s) => (process.platform === 'win32' ? s.toLowerCase() : s);
const rel = path.relative(cmp(realOrResolve(process.cwd())), cmp(realOrResolve(scratch)));
if (rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))) {
  console.error('--scratch must be outside the repository');
  process.exit(2);
}

mkdirSync(scratch, { recursive: true });
const runDir = mkdtempSync(path.join(scratch, 'run-tests-'));
const dataDir = path.join(runDir, 'data');
mkdirSync(dataDir);
const logPath = path.join(runDir, 'test.log');
const log = openSync(logPath, 'w');

let result;
try {
  result = spawnSync(process.execPath, args, {
    env: {
      ...process.env,
      TEMP: runDir,
      TMP: runDir,
      TMPDIR: runDir,
      CRUNCH_DATA_DIR: dataDir,
      CRUNCH_KERNEL_FETCH: 'off',
    },
    stdio: ['ignore', log, log],
  });
  if (result.error) writeFileSync(log, `Node launch failed: ${result.error.message}\n`);
  if (result.signal) writeFileSync(log, `Node terminated by ${result.signal}\n`);
} finally {
  closeSync(log);
}

const code = result.status ?? 1;
writeFileSync(path.join(runDir, 'exit-code.txt'), `${code}\n`);
console.log(`exit ${code}\nlog: ${logPath}`);
process.exitCode = code;
