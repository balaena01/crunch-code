#!/usr/bin/env node
// Re-runs only some CI steps (usually the ones that failed last time) inside a worktree made by
// precommit-overlay.mjs make. Stages: kernel place, sh-prep, ci-local --split --only. Each stage's start, end,
// exit code and seconds go to <out>/summary.txt; the last line is "ALL DONE". With --prev, prints the
// previous ci-local summary next to the new one, step by step. Runs node children with execFile/spawn, no shell.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HELP = `usage: node rerun-steps.mjs --dir <worktree> [options]
       node rerun-steps.mjs --compare --prev <old summary.txt> --new <new summary.txt>

  --dir <dir>        the worktree made by "precommit-overlay.mjs make" (required unless --compare)
  --repo <dir>       the repository (default: current folder); ci-local.mjs is looked up here
  --only <n,n>       CI step numbers to run (from "ci-local.mjs --list --split")
  --prev <file>      the previous ci-local summary.txt; without --only, its FAIL steps are run
  --out <dir>        where summary.txt and the stage logs go (default: <dir>-logs/rerun-<time>)
  --ci-local <file>  ci-local.mjs (default: <repo>/.crunch-code/skills/run-tests/scripts/ci-local.mjs)
  --workflow <file>  passed to ci-local (default: its own default, .github/workflows/test.yml)
  --no-place         skip "kernel-release.mjs place" in the worktree
  --no-sh-prep       skip "precommit-overlay.mjs sh-prep"
  --dry-run          print the stages and the step numbers, run nothing, write nothing
  --compare          only print the before/after table of two ci-local summary.txt files
  --help             this text

Exit code: 0 = every stage exited 0, 1 = a stage failed, 2 = bad arguments.`;

const argv = process.argv.slice(2);
if (!argv.length || argv.includes('--help') || argv.includes('-h')) { console.log(HELP); process.exit(argv.length ? 0 : 2); }
const VALUED = new Set(['--dir', '--repo', '--only', '--prev', '--new', '--out', '--ci-local', '--workflow']);
const FLAGS = new Set(['--no-place', '--no-sh-prep', '--dry-run', '--compare']);
const vals = {};
const flags = new Set();
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (VALUED.has(a)) {
    const v = argv[++i];
    if (v === undefined || v.startsWith('--')) { console.error(`${a} needs a value`); process.exit(2); }
    vals[a] = v;
  } else if (FLAGS.has(a)) flags.add(a);
  else { console.error(`unknown argument: ${a}`); process.exit(2); }
}

// "12. FAIL  exit 1  3.4s  node x  -> step-12.log" / "12. ok    exit 0 ..." / "12. SKIP  ..."
function readSummary(file) {
  const m = new Map();
  for (const l of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const r = /^\s*(\d+)\.\s+(ok|FAIL|SKIP)\b(?:\s+exit (\d+)\s+([\d.]+)s)?\s+(.*?)(?:\s+->.*)?$/.exec(l);
    if (r) m.set(Number(r[1]), { state: r[2], code: r[3], sec: r[4], run: r[5].replace(/\s+\(.*\)$/, '') });
  }
  return m;
}

function compare(prevFile, newFile) {
  const a = readSummary(prevFile);
  const b = readSummary(newFile);
  const nums = [...new Set([...a.keys(), ...b.keys()])].sort((x, y) => x - y)
    .filter((n) => (a.get(n)?.state === 'FAIL') || (b.get(n) && b.get(n).state !== 'SKIP'));
  const cell = (s) => (!s ? '-' : s.state === 'SKIP' ? 'SKIP' : `${s.state} (exit ${s.code}, ${s.sec}s)`);
  console.log('| step | before | after | result | command |');
  console.log('|---|---|---|---|---|');
  let still = 0;
  for (const n of nums) {
    const p = a.get(n); const q = b.get(n);
    const res = !q || q.state === 'SKIP' ? 'NOT RUN' : q.state === 'ok' ? (p?.state === 'FAIL' ? 'FIXED' : 'ok') : (p?.state === 'FAIL' ? 'STILL FAIL' : 'NEW FAIL');
    if (/FAIL/.test(res)) still++;
    console.log(`| ${n} | ${cell(p)} | ${cell(q)} | ${res} | ${(q || p).run.slice(0, 70)} |`);
  }
  console.log(`\n${still ? `${still} step(s) still fail` : 'no failing step among the ones compared'}`);
  return still ? 1 : 0;
}

if (flags.has('--compare')) {
  if (!vals['--prev'] || !vals['--new']) { console.error('--compare needs --prev and --new'); process.exit(2); }
  process.exit(compare(vals['--prev'], vals['--new']));
}

if (!vals['--dir']) { console.error('--dir is required'); process.exit(2); }
const repo = path.resolve(vals['--repo'] || '.');
const dir = path.resolve(vals['--dir']);
const here = path.dirname(fileURLToPath(import.meta.url));
const overlay = path.join(here, 'precommit-overlay.mjs');
const ciLocal = path.resolve(vals['--ci-local'] || path.join(repo, '.crunch-code', 'skills', 'run-tests', 'scripts', 'ci-local.mjs'));
const dry = flags.has('--dry-run');

let only = vals['--only'];
if (!only && vals['--prev']) {
  only = [...readSummary(vals['--prev'])].filter(([, s]) => s.state === 'FAIL').map(([n]) => n).join(',');
  if (!only) { console.error(`no FAIL step in ${vals['--prev']}; give --only`); process.exit(2); }
}
if (!only || !/^\d+(,\d+)*$/.test(only)) { console.error('give --only <n,n> or --prev <summary.txt> with FAIL steps'); process.exit(2); }
if (!fs.existsSync(dir)) { console.error(`STOP: ${dir} not found (run "precommit-overlay.mjs make" first)`); process.exit(1); }
if (!fs.existsSync(ciLocal)) { console.error(`STOP: ci-local.mjs not found at ${ciLocal}; give --ci-local`); process.exit(1); }

const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const out = path.resolve(vals['--out'] || `${dir}-logs/rerun-${stamp}`);
const inside = (base, t) => { const r = path.relative(base.toLowerCase(), t.toLowerCase()); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };
if (inside(repo, out)) { console.error('--out must be outside the repository (use your scratch folder)'); process.exit(2); }

const stages = [];
if (!flags.has('--no-place')) stages.push({ name: 'kernel-place', cwd: path.join(dir, 'scripts'), args: ['kernel-release.mjs', 'place'] });
if (!flags.has('--no-sh-prep')) stages.push({ name: 'sh-prep', cwd: repo, args: [overlay, 'sh-prep', '--repo', repo, '--dir', dir] });
stages.push({ name: `ci-local --only ${only}`, cwd: repo, log: 'ci-local',
  args: [ciLocal, '--repo', dir, '--split', '--only', only, '--out', path.join(out, 'ci'), ...(vals['--workflow'] ? ['--workflow', vals['--workflow']] : [])] });

console.log(`worktree ${dir}\nout      ${out}\nsteps    ${only}`);
if (dry) {
  console.log('\nDRY RUN, nothing run. Stages:');
  for (const s of stages) console.log(`  [${s.name}] (in ${s.cwd}) node ${s.args.join(' ')}`);
  if (vals['--prev']) console.log(`  then: compare ${vals['--prev']} with ${path.join(out, 'ci', 'summary.txt')}`);
  process.exit(0);
}

fs.mkdirSync(out, { recursive: true });
const sumFile = path.join(out, 'summary.txt');
const note = (l) => { fs.appendFileSync(sumFile, l + '\n'); console.log(l); };
const runStage = (s, logFile) => new Promise((resolve) => {
  const log = fs.createWriteStream(logFile);
  const child = spawn(process.execPath, s.args, { cwd: s.cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.pipe(log, { end: false });
  child.stderr.pipe(log, { end: false });
  child.on('error', (e) => { log.write(`spawn error: ${e.message}\n`); });
  child.on('close', (code) => { log.end(() => resolve(code ?? 1)); });
});

note(`rerun worktree=${dir} steps=${only}`);
let bad = 0;
for (const s of stages) {
  const logFile = path.join(out, `${(s.log || s.name).replace(/[^\w.-]+/g, '-')}.log`);
  const t0 = Date.now();
  note(`START ${s.name} ${new Date(t0).toISOString()}`);
  const code = await runStage(s, logFile);
  const sec = ((Date.now() - t0) / 1000).toFixed(1);
  note(`END   ${s.name} ${new Date().toISOString()} exit ${code} ${sec}s -> ${path.basename(logFile)}`);
  if (code !== 0) bad++;
  // Without a kernel or crunch-sh the CI steps fail for the wrong reason: stop before ci-local.
  if (code !== 0 && s.name !== stages[stages.length - 1].name) { note(`STOP: ${s.name} failed; ci-local not run`); break; }
}
const ciSum = path.join(out, 'ci', 'summary.txt');
if (fs.existsSync(ciSum)) {
  console.log(`\n--- ${ciSum} ---\n${fs.readFileSync(ciSum, 'utf8')}`);
  if (vals['--prev']) { console.log('--- before -> after ---'); compare(vals['--prev'], ciSum); }
}
note(`ALL DONE stages-failed=${bad}`);
process.exit(bad ? 1 : 0);
