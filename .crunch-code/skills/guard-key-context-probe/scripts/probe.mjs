import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const args = process.argv.slice(2);
if (args.includes('--help')) {
  console.log('Usage: node probe.mjs [--work-only]\nRun from repository root with CRUNCH_SCRATCH. Compare HEAD and WORK. Exit 1 for WORK failures, 2 for setup or cleanup errors.');
  process.exit(0);
}

const root = process.cwd();
const cases = [];
const ruleId = 'builtin:keys';
const nested = 'for d in docs src; do for f in AGENTS.md .crunch-code/prohibitions.json; do test -f "$d/$f"; done; done';
const read = 'cat "$HOME/.crunch-code/config.json"';
for (const [prefix, before] of [['bare', ''], ['semicolon', 'echo ready; '], ['newline', 'echo ready\n'], ['and', 'echo ready && ']]) {
  for (const [name, text, want = '-'] of [
    ['nested', nested],
    ['single', 'for f in .crunch-code/rules.json docs/file; do test -e "$f"; done'],
    ['bracket', nested.replace('test -f "$d/$f"', '[ -f "$d/$f" ]')],
    ['ordinary', 'cat docs/guide.md'],
    ['native', read, ruleId],
    ['predicate', 'test -f "$HOME/.crunch-code/config.json"', ruleId],
    ['mixed', nested + '; ' + read, ruleId],
    ['write', 'echo sample > "$HOME/.crunch-code/push.json"', ruleId],
  ]) cases.push({ name: prefix + '/' + name, command: before + text, want });
}

async function inspect(source, repo, data, scratch) {
  const load = file => import(pathToFileURL(path.join(source, 'server', file)));
  const tools = await load('tools.js');
  const ap = await load('approvals.js');
  if (tools.OFF_LIMITS.length !== 1 || tools.OFF_LIMITS[0] !== data) throw Error();
  const rows = [];
  for (const { command } of cases) {
    const details = await tools.describeForApproval('run_command', { command }, repo, { roots: [scratch], dialect: 'posix' });
    const direct = !!ap.keyHit(details.op);
    let event;
    const emit = e => { if (e.type === 'approval.request') event = e; };
    const pending = ap.requestApproval({ scope: 'fixture', id: 'probe', tool: 'run_command', mode: 'ask', details, emit });
    if (!event) throw Error();
    ap.answerApproval(event.id, 'deny');
    if (await pending !== 'deny') throw Error();
    const ids = (event.prohibited?.hits || []).map(h => /^builtin:[a-z-]+$/.test(h.id) ? h.id : 'other');
    const result = event.prohibited ? ids.sort().join('+') || 'unknown' : '-';
    rows.push(direct === ids.includes(ruleId) ? result : result + '/keyHit-mismatch');
  }
  return rows;
}

const run = (program, argv, opts = {}) => execFileSync(program, argv, {
  stdio: 'pipe', windowsHide: true, maxBuffer: 32 * 1024 * 1024, ...opts
});
function verify(...dirs) {
  for (const dir of dirs) {
    if (!fs.lstatSync(dir).isDirectory() || path.relative(dir, fs.realpathSync.native(dir))) throw Error();
  }
  if (process.platform === 'win32') run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    '$ErrorActionPreference="Stop"; foreach ($d in ($env:PROBE_DIRS | ConvertFrom-Json)) { if ((Get-Item -Force -LiteralPath $d).Attributes -band [IO.FileAttributes]::ReparsePoint) { exit 2 } }'
  ], { env: { ...process.env, PROBE_DIRS: JSON.stringify(dirs) } });
}

let phase = 'setup';
async function main() {
  const parent = process.env.CRUNCH_SCRATCH || '';
  if (args.some(a => a !== '--work-only') || !path.isAbsolute(parent) ||
      path.basename(path.dirname(parent)) !== 'scratch' || !fs.existsSync('server/approvals.js')) throw Error();
  verify(path.dirname(parent), parent);
  const rel = path.relative(fs.realpathSync.native(root), parent);
  if (!path.isAbsolute(rel) && !rel.startsWith('..' + path.sep)) throw Error();
  const lab = path.join(parent, 'ctx-keys');
  let created = false;
  try { fs.mkdirSync(lab); created = true; } catch (e) { if (e.code !== 'EEXIST') throw e; }
  verify(lab);
  const base = fs.mkdtempSync(path.join(lab, 'context-'));
  const home = path.join(base, 'home-fixture');
  const repo = path.join(home, 'repo');
  const data = path.join(home, '.crunch-code');
  const scratch = path.join(data, 'scratch', 'session');
  const head = path.join(base, 'head');
  try {
    verify(base);
    for (const dir of [home, repo, data, path.dirname(scratch), scratch, head]) fs.mkdirSync(dir);
    verify(home, repo, data, path.dirname(scratch), scratch, head);
    if (!args.length) {
      phase = 'HEAD archive';
      const archive = run('git', ['archive', '--format=tar', 'HEAD', 'server', 'web/js', 'package.json']);
      run('tar', ['-xf', '-'], { cwd: head, input: archive });
    }
    Object.assign(process.env, { HOME: home, USERPROFILE: home, CRUNCH_DATA_DIR: data,
      CRUNCH_SCRATCH: scratch, CRUNCH_SH: 'off', CRUNCH_AUTO_APPROVE: '0' });
    process.chdir(repo);
    if (os.homedir() !== home) throw Error();
    phase = 'HEAD';
    const old = args.length ? null : await inspect(head, repo, data, scratch);
    phase = 'WORK';
    const current = await inspect(root, repo, data, scratch);
    let failed = 0;
    console.log('status | case | expected | HEAD | WORK');
    cases.forEach(({ name, want }, i) => {
      const bad = current[i] !== want;
      const prior = old && old[i] !== want;
      if (!bad && !prior) return;
      if (bad) failed++;
      const mark = !old ? 'FAIL' : !bad ? 'FIXED' : !prior ? 'NEW' : old[i] === current[i] ? 'BOTH' : 'CHANGED';
      console.log([mark, name, want, old?.[i] ?? 'n/a', current[i]].join(' | '));
    });
    console.log('CASES', cases.length, 'WORK FAILED', failed);
    if (failed) process.exitCode = 1;
  } finally {
    process.chdir(root);
    const previous = phase;
    phase = 'cleanup';
    verify(parent, lab, base);
    fs.rmSync(base, { recursive: true, maxRetries: 3 });
    if (fs.existsSync(base)) throw Error();
    if (created && !fs.readdirSync(lab).length) fs.rmdirSync(lab);
    console.log('CLEANUP OK');
    phase = previous;
  }
}
main().catch(() => {
  console.error('Probe failed during ' + phase);
  process.exitCode = 2;
});
