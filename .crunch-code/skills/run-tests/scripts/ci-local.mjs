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
  --out <dir>        folder for the logs and summary.txt (default: a new folder in the OS temp folder)
  --list             only print the steps and what would run; run nothing
  --split            run each part of an "npm test" chain (package.json "test") as its own step
  --only <n,n>       run only these step numbers (from --list)
  --with-place       also run "kernel-release.mjs place" (skipped by default: it writes a kernel into
                     kernel/.lake/build/bin and downloads it with gh)
  --help             this text

Steps with "git config --global" are never run (they change your own git settings).
Exit code: 0 when every step that ran passed, 1 otherwise.`;

const argv = process.argv.slice(2);
const opt = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
if (argv.includes('--help')) { console.log(HELP); process.exit(0); }

const repo = path.resolve(opt('--repo') || '.');
const wfPath = path.join(repo, opt('--workflow') || '.github/workflows/test.yml');
const only = opt('--only') ? new Set(opt('--only').split(',').map(Number)) : null;

// Minimal reader for the steps of a GitHub workflow: "- run: cmd", "- name: x" + "run: cmd", "run: |" blocks.
function readSteps(text) {
  const lines = text.split(/\r?\n/);
  const steps = [];
  let cur = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const item = /^(\s*)-\s+(.*)$/.exec(line);
    const body = item ? item[2] : line.trim();
    if (item) { cur = { name: '', run: '', uses: '' }; steps.push(cur); }
    if (!cur) continue;
    let m;
    if ((m = /^name:\s*(.*)$/.exec(body))) cur.name = m[1].replace(/^['"]|['"]$/g, '');
    else if ((m = /^uses:\s*(.*)$/.exec(body))) cur.uses = m[1];
    else if ((m = /^run:\s*(.*)$/.exec(body))) {
      if (/^[|>]-?$/.test(m[1])) {
        const indent = /^\s*/.exec(lines[i + 1] || '')[0].length;
        const block = [];
        while (i + 1 < lines.length && (lines[i + 1].trim() === '' || /^\s*/.exec(lines[i + 1])[0].length >= indent)) {
          block.push(lines[++i].slice(indent));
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
    ? parts.map((p) => ({ name: `npm test: ${p}`, run: p })) : [s]));
}

steps.forEach((s, i) => {
  s.n = i + 1;
  if (/git\s+config\s+--global/.test(s.run)) s.skip = 'changes your global git config';
  else if (/kernel-release\.mjs\s+place/.test(s.run) && !argv.includes('--with-place')) s.skip = 'writes kernel/.lake (use --with-place)';
  else if (only && !only.has(s.n)) s.skip = 'not in --only';
});

if (argv.includes('--list')) {
  console.log(`workflow: ${path.relative(repo, wfPath)}`);
  for (const s of steps) console.log(`${String(s.n).padStart(2)}. ${s.skip ? 'SKIP' : 'RUN '} ${s.run.replace(/\n/g, ' ; ')}${s.skip ? `   (${s.skip})` : ''}`);
  process.exit(0);
}

const out = path.resolve(opt('--out') || fs.mkdtempSync(path.join(os.tmpdir(), 'ci-local-')));
fs.mkdirSync(out, { recursive: true });
const gitStatus = () => execFileSync('git', ['status', '--short'], { cwd: repo, encoding: 'utf8' });
const before = gitStatus();
fs.writeFileSync(path.join(out, 'git-status-before.txt'), before);

const runOne = (s, logFile) => new Promise((resolve) => {
  const log = fs.createWriteStream(logFile);
  const child = spawn(s.run, { cwd: repo, shell: true, env: process.env });
  child.stdout.pipe(log, { end: false });
  child.stderr.pipe(log, { end: false });
  child.on('close', (code) => { log.end(); log.on('finish', () => resolve(code ?? 1)); });
  child.on('error', (e) => { log.write(`spawn error: ${e.message}\n`); });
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
