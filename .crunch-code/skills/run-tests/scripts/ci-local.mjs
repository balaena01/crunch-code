#!/usr/bin/env node
// Runs the `run:` steps of .github/workflows/test.yml in the working tree, one after another, with one log per
// step and a summary (exit code, seconds, FAIL / ✗ / warn lines). Compares `git status --short` before and after.
// Changes no file in the repository and commits nothing.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';

const HELP = `usage: node ci-local.mjs [options]

  --repo <dir>       repository (default: current folder)
  --workflow <file>  workflow file, relative to the repo (default: .github/workflows/test.yml)
  --out <dir>        folder for the logs and summary.txt (default: a new folder in CRUNCH_SCRATCH or OS temp; must be outside the repo)
  --list             only print the steps and what would run; run nothing
  --split            run each part of an "npm test" chain (package.json "test") as its own step
  --only <n,n>       run only these step numbers (from --list)
  --with-place       also run "kernel-release.mjs place" (skipped by default: it writes a kernel into
                     kernel/.lake/build/bin and downloads it with gh)
  --help             this text

Steps with "git config --global" are never run (they change your own git settings).
Exit code: 0 when every step that ran passed and git status stayed the same, 1 otherwise.`;

const argv = process.argv.slice(2);
const opt = (name) => {
  const i = argv.indexOf(name);
  if (i < 0) return undefined;
  const v = argv[i + 1];
  if (v === undefined || v.startsWith('--')) { console.error(`${name} needs a value`); process.exit(2); }
  return v;
};
if (argv.includes('--help') || argv.includes('-h')) { console.log(HELP); process.exit(0); }

const repo = path.resolve(opt('--repo') || '.');
const wfPath = path.join(repo, opt('--workflow') || '.github/workflows/test.yml');
const only = opt('--only') ? new Set(opt('--only').split(',').map(Number)) : null;

// Minimal reader for the steps of a GitHub workflow: "- run: cmd", "- name: x" + "run: cmd", "run: |" blocks,
// step-level "working-directory:", "if:", and "env:" key/value pairs.
function readSteps(text) {
  const lines = text.split(/\r?\n/);
  const steps = [];
  let cur = null;
  let inEnv = false;
  let envIndent = -1;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const item = /^(\s*)-\s+(.*)$/.exec(line);
    const body = item ? item[2] : line.trim();
    const indent = /^\s*/.exec(line)[0].length;
    if (item) { cur = { name: '', run: '', uses: '', cwd: '', cond: '', env: {} }; steps.push(cur); inEnv = false; envIndent = -1; }
    if (!cur) continue;
    if (inEnv) {
      if (line.trim() === '') continue;
      if (indent > envIndent) {
        const kv = /^([A-Za-z_][A-Za-z0-9_]*)\s*:\s*(.*)$/.exec(body);
        if (kv && !/\$\{\{/.test(kv[2])) cur.env[kv[1]] = kv[2].trim().replace(/^['"]|['"]$/g, '');
        continue;
      }
      inEnv = false;
    }
    let m;
    if ((m = /^name:\s*(.*)$/.exec(body))) cur.name = m[1].replace(/^['"]|['"]$/g, '');
    else if ((m = /^uses:\s*(.*)$/.exec(body))) cur.uses = m[1];
    else if ((m = /^working-directory:\s*(.*)$/.exec(body))) cur.cwd = m[1].trim().replace(/^['"]|['"]$/g, '');
    else if ((m = /^if:\s*(.*)$/.exec(body))) cur.cond = m[1].trim().replace(/^(['"])(.*)\1$/, '$2');
    else if (/^env:\s*$/.test(body)) { inEnv = true; envIndent = indent; }
    else if ((m = /^run:\s*(.*)$/.exec(body))) {
      if (/^[|>]-?$/.test(m[1])) {
        const blockIndent = /^\s*/.exec(lines[i + 1] || '')[0].length;
        const block = [];
        while (i + 1 < lines.length && (lines[i + 1].trim() === '' || /^\s*/.exec(lines[i + 1])[0].length >= blockIndent)) {
          block.push(lines[++i].slice(blockIndent));
        }
        cur.run = block.join('\n').trim();
      } else cur.run = m[1];
    }
  }
  return steps.filter((s) => s.run || s.uses);
}

const wf = fs.readFileSync(wfPath, 'utf8');
const jobsAt = wf.search(/^\s*steps:\s*$/m);
let steps = readSteps(jobsAt >= 0 ? wf.slice(jobsAt) : wf).filter((s) => s.run);

if (argv.includes('--split')) {
  const pkg = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8'));
  const parts = String(pkg.scripts?.test || '').split('&&').map((s) => s.trim()).filter(Boolean);
  steps = steps.flatMap((s) => (s.run.trim() === 'npm test' && parts.length
    ? parts.map((p) => ({ name: `npm test: ${p}`, run: p, env: { ...(s.env || {}) } })) : [s]));
}

const runnerOs = process.platform === 'win32' ? 'Windows' : process.platform === 'darwin' ? 'macOS' : 'Linux';
steps.forEach((s, i) => {
  s.n = i + 1;
  const osMatch = /^runner\.os\s*==\s*['"](Windows|Linux|macOS)['"]$/.exec(s.cond || '');
  if (/git\s+config\s+--global/.test(s.run)) s.skip = 'changes your global git config';
  else if (/kernel-release\.mjs\s+place/.test(s.run) && !argv.includes('--with-place')) s.skip = 'writes kernel/.lake (use --with-place)';
  else if (/sh-release\.mjs\s+place/.test(s.run) && !argv.includes('--with-place')) s.skip = 'fetches crunch-sh release (use --with-place or sh-prep)';
  else if (osMatch && osMatch[1] !== runnerOs) s.skip = `only on ${osMatch[1]}`;
  else if (only && !only.has(s.n)) s.skip = 'not in --only';
});

if (argv.includes('--list')) {
  console.log(`workflow: ${path.relative(repo, wfPath)}`);
  for (const s of steps) {
    const cwdNote = s.cwd ? ` (in ${s.cwd})` : '';
    const envNote = s.env && Object.keys(s.env).length ? ` [${Object.entries(s.env).map(([k, v]) => `${k}=${v}`).join(' ')}]` : '';
    console.log(`${String(s.n).padStart(2)}. ${s.skip ? 'SKIP' : 'RUN '} ${s.run.replace(/\n/g, ' ; ')}${cwdNote}${envNote}${s.skip ? `   (${s.skip})` : ''}`);
  }
  process.exit(0);
}

const realOrResolve = (p) => { try { return fs.realpathSync(path.resolve(p)); } catch { return path.resolve(p); } };
const insideRepo = (target) => {
  const cmp = (s) => (process.platform === 'win32' ? s.toLowerCase() : s);
  const rel = path.relative(cmp(realOrResolve(repo)), cmp(realOrResolve(target)));
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
};

const tmpBase = process.env.CRUNCH_SCRATCH ? path.resolve(process.env.CRUNCH_SCRATCH) : os.tmpdir();
const outArg = opt('--out');
const out = outArg
  ? path.resolve(outArg)
  : (fs.mkdirSync(tmpBase, { recursive: true }), fs.mkdtempSync(path.join(tmpBase, 'crunch-ci-local-')));
if (insideRepo(out)) {
  console.error(`--out must be outside the repository (use your scratch folder): ${out}`);
  process.exit(2);
}
fs.mkdirSync(out, { recursive: true });
const gitStatus = () => execFileSync('git', ['status', '--short'], { cwd: repo, encoding: 'utf8' });
const before = gitStatus();
fs.writeFileSync(path.join(out, 'git-status-before.txt'), before);

let activeChild = null;
const killTree = (pid) => {
  if (!pid) return;
  try {
    if (process.platform === 'win32') execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    else {
      try { process.kill(-pid, 'SIGKILL'); } catch { process.kill(pid, 'SIGKILL'); }
    }
  } catch { /* already gone */ }
};
const onSig = () => {
  if (activeChild?.pid) killTree(activeChild.pid);
  process.exit(1);
};
process.once('SIGINT', onSig);
process.once('SIGTERM', onSig);

const runOne = (s, logFile) => new Promise((resolve) => {
  const log = fs.createWriteStream(logFile);
  const cmdStr = process.platform === 'win32'
    ? s.run.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).join(' && ')
    : s.run;
  const stepEnv = { ...process.env, ...(s.env || {}) };
  if (/\bcargo\b/.test(cmdStr)) {
    const cargoBin = path.join(os.homedir(), '.cargo', 'bin');
    if (fs.existsSync(cargoBin) && !String(stepEnv.PATH || '').toLowerCase().includes(cargoBin.toLowerCase())) {
      stepEnv.PATH = `${cargoBin}${path.delimiter}${stepEnv.PATH || ''}`;
    }
  }
  const stepCwd = s.cwd ? path.join(repo, s.cwd) : repo;
  const child = spawn(cmdStr, { cwd: stepCwd, shell: true, env: stepEnv, windowsHide: true, detached: process.platform !== 'win32' });
  activeChild = child;
  let settled = false;
  const done = (code) => {
    if (settled) return;
    settled = true;
    activeChild = null;
    log.end();
    log.once('finish', () => resolve(code));
  };
  child.stdout.pipe(log, { end: false });
  child.stderr.pipe(log, { end: false });
  child.on('close', (code) => done(code ?? 1));
  child.on('error', (e) => { log.write(`spawn error: ${e.message}\n`); done(1); });
});

const summary = [];
let failed = 0;
for (const s of steps) {
  if (s.skip) { summary.push(`${String(s.n).padStart(2)}. SKIP  ${s.run}   (${s.skip})`); continue; }
  const logFile = path.join(out, `step-${String(s.n).padStart(2, '0')}.log`);
  process.stdout.write(`${s.n}. ${s.run} ... `);
  const t0 = Date.now();
  const code = await runOne(s, logFile);
  const sec = ((Date.now() - t0) / 1000).toFixed(1);
  const text = fs.readFileSync(logFile, 'utf8');
  const hits = text.split(/\r?\n/).filter((l) => /\bFAIL\b|✗|\bwarn/i.test(l));
  if (code !== 0) failed++;
  console.log(`${code === 0 ? 'ok' : `FAIL (exit ${code})`} ${sec}s`);
  summary.push(`${String(s.n).padStart(2)}. ${code === 0 ? 'ok  ' : 'FAIL'}  exit ${code}  ${sec}s  ${s.run}  -> ${path.basename(logFile)}`);
  for (const h of hits.slice(0, 20)) summary.push(`      | ${h.trim()}`);
  if (hits.length > 20) summary.push(`      | ... ${hits.length - 20} more lines in ${path.basename(logFile)}`);
}

const after = gitStatus();
fs.writeFileSync(path.join(out, 'git-status-after.txt'), after);
summary.push('');
summary.push(after === before ? 'git status: same before and after' : 'git status: CHANGED (see git-status-before.txt / git-status-after.txt)');
summary.push(`steps failed: ${failed}`);
fs.writeFileSync(path.join(out, 'summary.txt'), summary.join('\n') + '\n');
console.log('\n' + summary.join('\n'));
console.log(`\nlogs: ${out}`);
process.exit(failed || after !== before ? 1 : 0);
