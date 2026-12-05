import { spawnSync } from 'node:child_process';
import { closeSync, mkdirSync, mkdtempSync, openSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const help = `Usage: node run-isolated.mjs <check|server|orch> --scratch <absolute-path>

Run from the repository root. Pass the existing Crunch Code scratch folder.
Each run saves test.log and exit-code.txt in its own scratch subfolder.`;

const tests = new Map([
  ['check', ['scripts/check.js']],
  ['server', ['scripts/server-test.js']],
  ['orch', ['scripts/server-test.js', '--orch']],
]);
const [test, option, scratch, ...extra] = process.argv.slice(2);
if (test === '--help') {
  console.log(help);
  process.exit(0);
}

const args = tests.get(test);
if (!args || option !== '--scratch' || !scratch || !path.isAbsolute(scratch) || extra.length) {
  console.error(help);
  process.exit(2);
}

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
