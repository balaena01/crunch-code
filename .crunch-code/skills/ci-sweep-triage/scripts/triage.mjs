#!/usr/bin/env node
// CI sweep triage: which run failed on which commit, does HEAD already hold a later fix, and does the
// same sweep fail on the old commit and pass on HEAD here. git and gh run through execFile (no shell).
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HELP = `node triage.mjs <step> [options]

Steps:
  ci        the failed CI run: its commit (headSha) and time, the sweep's failed screens and their problem
            lines, whether HEAD holds that commit, and the commits after it (those touching web/ or the sweep
            are marked *). Prints the SWEEP_ONLY words to use next. Reads only (gh, git).
  compare   makes a copy of the failed commit (git archive) and of HEAD, runs the same sweep in both
            (SWEEP_ONLY, SWEEP_LANG), and prints old -> new: ok count, failed lines, the result line.
            With --check it also runs the test server scenario with that measuring module in both copies
            and prints each measured value old -> new.
  full      the whole sweep on HEAD (a copy) in each language of --langs, one log per language, then the
            ok count and the failed lines. About 5-10 minutes per language.

Options:
  --run <id>        the CI run (default: the newest failed run whose log has a failed sweep line)
  --sha <sha>       the old commit for compare (default: the headSha of --run / that newest failed run)
  --only <words>    SWEEP_ONLY for compare, e.g. switcher or "switcher,guild" (default: the failed screens)
  --lang <en|ja>    SWEEP_LANG for compare (default en: CI's browser is English)
  --langs <list>    languages for full (default en,ja)
  --worktree        use the repository folder itself as "new" (uncommitted changes count) instead of a HEAD copy
  --check <file>    a scenario.mjs --check module (see scripts/measure.mjs); compare runs it old and new
  --out <dir>       where copies and logs go: your scratch folder (needed by compare and full; not in the repo)
  --root <dir>      the repository (default: the current folder)
  --timeout <s>     time limit of one sweep or check (default 600)
  --dry-run         print what would run; start nothing
  --help            this text`;

const argv = process.argv.slice(2);
if (!argv.length || argv.includes('--help') || argv.includes('-h')) { console.log(HELP); process.exit(0); }
const step = argv[0];
const opt = (name, def) => { const i = argv.indexOf(name); return i > 0 && argv[i + 1] !== undefined ? argv[i + 1] : def; };
const has = (name) => argv.includes(name);
if (!['ci', 'compare', 'full'].includes(step)) { console.error(`unknown step: ${step} (ci, compare, full; --help)`); process.exit(2); }

const ROOT = path.resolve(opt('--root', process.cwd()));
const DRY = has('--dry-run');
const TIMEOUT = Number(opt('--timeout', 600)) * 1000;
const SCENARIO = path.join(ROOT, '.crunch-code/skills/test-server-scenario/scripts/scenario.mjs');
const run = (cmd, args, o = {}) => execFileSync(cmd, args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, ...o });
const short = (sha) => String(sha).slice(0, 7);

if (!fs.existsSync(path.join(ROOT, 'scripts/sweep.mjs'))) { console.error(`no scripts/sweep.mjs in ${ROOT} (use --root)`); process.exit(2); }

function outDir() {
  const out = opt('--out');
  if (!out) { console.error('--out <scratch folder> is needed'); process.exit(2); }
  const abs = path.resolve(out);
  const rel = path.relative(ROOT, abs);
  if (!rel.startsWith('..') && !path.isAbsolute(rel)) { console.error(`--out is inside the repository (${abs}); use your scratch folder`); process.exit(2); }
  if (!DRY) fs.mkdirSync(abs, { recursive: true });
  return abs;
}

// "✗    [720×620 ]label[: never opened ...]" and the indented problem lines under it
function sweepFailures(lines) {
  const fails = [];
  for (const raw of lines) {
    const line = raw.replace(/^[^\t]*\t[^\t]*\t\S+Z /, '').replace(/^\S+Z /, '');
    const m = line.match(/^✗ {4}(?:(\d+×\d+) )?(.+?)(?::.*)?$/);
    if (m) fails.push({ size: m[1] || '390×844', label: m[2].trim(), problems: [] });
    else if (fails.length && /^ {6,}\S/.test(line)) fails[fails.length - 1].problems.push(line.trim());
  }
  return fails;
}

function runLog(id) {
  try { return run('gh', ['run', 'view', String(id), '--log'], { stdio: ['ignore', 'pipe', 'ignore'] }).split(/\r?\n/); } catch { return []; }
}

function findRun() {
  const runs = JSON.parse(run('gh', ['run', 'list', '--limit', '20', '--json', 'databaseId,headSha,conclusion,createdAt,displayTitle,workflowName']));
  const want = opt('--run');
  if (want) {
    const r = runs.find((x) => String(x.databaseId) === String(want));
    if (r) return { r, log: runLog(r.databaseId) };
    const one = JSON.parse(run('gh', ['run', 'view', String(want), '--json', 'databaseId,headSha,conclusion,createdAt,displayTitle,workflowName']));
    return { r: one, log: runLog(want) };
  }
  for (const r of runs.filter((x) => x.conclusion === 'failure')) {
    const log = runLog(r.databaseId);
    if (log.some((l) => /✗ sweep:/.test(l))) return { r, log };
    console.log(`skip run ${r.databaseId} (${short(r.headSha)}): failed, but not in the sweep`);
  }
  return null;
}

function stepCi() {
  const found = findRun();
  if (!found) { console.log('no failed run with a failed sweep among the last 20 runs'); return; }
  const { r, log } = found;
  console.log(`run      ${r.databaseId} · ${r.workflowName} · ${r.conclusion} · ${r.createdAt}`);
  console.log(`commit   ${r.headSha} · ${r.displayTitle}`);
  const result = log.find((l) => /[✓✗] sweep:/.test(l));
  if (result) console.log(`sweep    ${result.replace(/^.*?([✓✗] sweep:)/, '$1')}`);
  const fails = sweepFailures(log);
  for (const f of fails) {
    console.log(`  ✗ ${f.size} ${f.label}`);
    for (const p of f.problems.slice(0, 6)) console.log(`      ${p}`);
  }
  let contains = false;
  try { run('git', ['merge-base', '--is-ancestor', r.headSha, 'HEAD']); contains = true; } catch {}
  const head = run('git', ['rev-parse', 'HEAD']).trim();
  console.log(`HEAD     ${short(head)} ${contains ? 'holds' : 'does NOT hold'} ${short(r.headSha)}`);
  if (contains && head !== r.headSha) {
    const after = run('git', ['log', '--format=%h|%ad|%s', '--date=format:%m/%d %H:%M', `${r.headSha}..HEAD`]).trim().split('\n').filter(Boolean);
    console.log(`after it ${after.length} commit(s) (* = touches web/ or scripts/sweep.mjs):`);
    for (const c of after.slice(0, 20)) {
      const [h, d, s] = c.split('|');
      const files = run('git', ['show', '--name-only', '--format=', h]).split('\n');
      const mark = files.some((f) => f.startsWith('web/') || f === 'scripts/sweep.mjs') ? '*' : ' ';
      console.log(`  ${mark} ${h} ${d} ${s.slice(0, 90)}`);
    }
  } else if (head === r.headSha) console.log('HEAD is the failed commit itself: nothing after it yet');
  const words = [...new Set(fails.map((f) => f.label.toLowerCase()))];
  if (words.length) console.log(`next     node triage.mjs compare --sha ${short(r.headSha)} --only "${words.join(',')}" --out <scratch>`);
}

function failedSha() {
  const sha = opt('--sha');
  if (sha) return { sha: run('git', ['rev-parse', sha]).trim(), only: null };
  const found = findRun();
  if (!found) { console.error('no failed sweep run found; give --sha'); process.exit(2); }
  return { sha: found.r.headSha, only: [...new Set(sweepFailures(found.log).map((f) => f.label.toLowerCase()))].join(',') };
}

// a clean copy of a commit: git archive into a tar inside the folder, then tar -x there (relative paths,
// so Windows tar and Git Bash tar both read it)
function copyOf(sha, dir) {
  if (DRY) { console.log(`[dry] git archive ${short(sha)} -> ${dir}`); return dir; }
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  run('git', ['archive', '--format=tar', '-o', path.join(dir, 'src.tar'), sha]);
  execFileSync('tar', ['-xf', 'src.tar'], { cwd: dir });
  fs.rmSync(path.join(dir, 'src.tar'));
  return dir;
}

function spawnLog(cmd, args, { cwd, env, log }) {
  if (DRY) { console.log(`[dry] (cd ${cwd}) ${Object.entries(env || {}).map(([k, v]) => `${k}=${v} `).join('')}${cmd} ${args.join(' ')} > ${log}`); return Promise.resolve(0); }
  return new Promise((resolve) => {
    const fd = fs.openSync(log, 'w');
    const child = spawn(cmd, args, { cwd, env: { ...process.env, ...env }, stdio: ['ignore', fd, fd] });
    const timer = setTimeout(() => { child.kill(); fs.appendFileSync(log, `\n[triage] stopped after ${TIMEOUT / 1000}s\n`); }, TIMEOUT);
    child.on('exit', (code) => { clearTimeout(timer); fs.closeSync(fd); resolve(code ?? 1); });
  });
}

function summarize(log) {
  if (DRY || !fs.existsSync(log)) return { ok: 0, fails: [], result: '(not run)', errors: [] };
  const lines = fs.readFileSync(log, 'utf8').split(/\r?\n/);
  return {
    ok: lines.filter((l) => /^ok\s/.test(l)).length,
    fails: sweepFailures(lines),
    result: lines.find((l) => /^[✓✗] sweep:|^skip sweep|\[triage\] stopped/.test(l)) || '(no result line: read the log)',
    errors: lines.filter((l) => /page errors/.test(l)),
  };
}

async function sweep(dir, env, log) {
  const t = Date.now();
  const code = await spawnLog(process.execPath, ['scripts/sweep.mjs'], { cwd: dir, env, log });
  if (!DRY) console.log(`  done in ${Math.round((Date.now() - t) / 1000)}s, exit ${code}: ${log}`);
  return summarize(log);
}

function printSide(name, s) {
  console.log(`${name}: ok ${s.ok} · ${s.result}`);
  for (const f of s.fails) { console.log(`  ✗ ${f.size} ${f.label}`); for (const p of f.problems.slice(0, 4)) console.log(`      ${p}`); }
  for (const e of s.errors.slice(0, 3)) console.log(`  ${e.trim().slice(0, 160)}`);
}

// scenario.mjs --check prints one JSON object per measurement; pair them by "label"
function jsonLines(log) {
  if (DRY || !fs.existsSync(log)) return [];
  return fs.readFileSync(log, 'utf8').split(/\r?\n/).filter((l) => l.startsWith('{')).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
}

async function stepCompare() {
  const out = outDir();
  const { sha, only: fromCi } = failedSha();
  const only = opt('--only', fromCi || '');
  const lang = opt('--lang', 'en');
  const head = run('git', ['rev-parse', 'HEAD']).trim();
  const oldDir = copyOf(sha, path.join(out, `old-${short(sha)}`));
  const newDir = has('--worktree') ? ROOT : copyOf(head, path.join(out, `new-${short(head)}`));
  const newName = has('--worktree') ? `worktree (HEAD ${short(head)} + changes)` : `HEAD ${short(head)}`;
  const env = { SWEEP_LANG: lang, ...(only ? { SWEEP_ONLY: only } : {}) };
  console.log(`sweep SWEEP_LANG=${lang} SWEEP_ONLY=${only || '(all)'}`);
  console.log(`old ${short(sha)} ...`);
  const a = await sweep(oldDir, env, path.join(out, `sweep-old-${short(sha)}-${lang}.log`));
  console.log(`new ${newName} ...`);
  const b = await sweep(newDir, env, path.join(out, `sweep-new-${short(head)}-${lang}.log`));
  console.log('');
  printSide(`old ${short(sha)}`, a);
  printSide(`new ${newName}`, b);
  const check = opt('--check');
  if (check) {
    const mod = path.resolve(check);
    if (!fs.existsSync(SCENARIO)) { console.error(`no ${SCENARIO}`); process.exit(2); }
    const port = 3960 + Math.floor(Math.random() * 30);
    const args = (root, p) => [SCENARIO, '--root', root, '--port', String(p), '--prompt', 'measure', '--until', 'none', '--check', mod];
    const la = path.join(out, `check-old-${short(sha)}.log`);
    const lb = path.join(out, `check-new-${short(head)}.log`);
    console.log(`\ncheck ${path.basename(mod)} old ...`);
    await spawnLog(process.execPath, args(oldDir, port), { cwd: ROOT, log: la });
    console.log('check new ...');
    await spawnLog(process.execPath, args(newDir, port + 1), { cwd: ROOT, log: lb });
    const A = jsonLines(la), B = jsonLines(lb);
    const keys = [...new Set([...A, ...B].map((o, i) => o.label ?? `#${i}`))];
    console.log(`\nmeasured old ${short(sha)} -> new (only values that differ are marked *)`);
    for (const k of keys) {
      const x = A.find((o) => o.label === k) || {}, y = B.find((o) => o.label === k) || {};
      const fields = [...new Set([...Object.keys(x), ...Object.keys(y)])].filter((f) => f !== 'label');
      console.log(`  ${k}: ${fields.map((f) => `${JSON.stringify(x[f]) === JSON.stringify(y[f]) ? '' : '*'}${f} ${JSON.stringify(x[f])} -> ${JSON.stringify(y[f])}`).join(' · ')}`);
    }
    for (const [n, l] of [['old', la], ['new', lb]]) {
      if (DRY || !fs.existsSync(l)) continue;
      const tail = fs.readFileSync(l, 'utf8').split(/\r?\n/).filter((s) => /FAIL|✗|fail/i.test(s)).slice(0, 4);
      for (const s of tail) console.log(`  ${n}: ${s.trim().slice(0, 160)}`);
    }
  }
  if (!DRY) {
    const verdict = a.fails.length && !b.fails.length ? 'the old commit fails here as on CI and the new one passes: fixed'
      : !a.fails.length && !b.fails.length ? 'both pass here: the CI failure did not come back on this PC (try the other --lang, or Linux: wsl-linux-ci-repro)'
      : b.fails.length ? 'the new one still fails' : '?';
    console.log(`\nverdict  ${verdict}`);
  }
}

async function stepFull() {
  const out = outDir();
  const head = run('git', ['rev-parse', 'HEAD']).trim();
  const dir = has('--worktree') ? ROOT : copyOf(head, path.join(out, `new-${short(head)}`));
  const results = [];
  for (const lang of opt('--langs', 'en,ja').split(',').map((s) => s.trim()).filter(Boolean)) {
    console.log(`full sweep SWEEP_LANG=${lang} on ${has('--worktree') ? 'the worktree' : short(head)} ...`);
    results.push([lang, await sweep(dir, { SWEEP_LANG: lang }, path.join(out, `sweep-full-${short(head)}-${lang}.log`))]);
  }
  console.log('');
  for (const [lang, s] of results) printSide(lang, s);
}

try {
  if (step === 'ci') stepCi();
  else if (step === 'compare') await stepCompare();
  else await stepFull();
} catch (err) {
  console.error(String(err.stderr || err.message || err).trim().slice(0, 600));
  process.exit(1);
}
