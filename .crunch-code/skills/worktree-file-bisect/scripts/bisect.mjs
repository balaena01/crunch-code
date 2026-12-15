// Find which changed files make a check fail. Copy the working tree (tracked + untracked, not ignored) into a work
// folder, then for each group of suspect files put the HEAD version into the copy, run the same check, and put the
// working-tree version back. Prints a table "group -> exit code, FAIL count, FAILs gone, new FAILs" against a baseline
// run on the unchanged copy. The repository is only read (git ls-files, git show, git diff); all writes go to --work.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';

const HELP = `Usage: node bisect.mjs --work <folder> [groups] [check] [options]

Groups (one run per group; files in a group are put back to HEAD together):
  --file <a[+b...]>  a group: one path, or several joined with + (repeat --file for more groups)
  --each-changed     one group per changed file (git diff --name-only HEAD, plus untracked files)
  --match <regex>    with --each-changed: only paths that match (for example "^server/")

Layers (instead of groups, requires -- <argv...> and tar):
  --layer <patch>    repeat in order: HEAD, HEAD + first patch, HEAD + first + second, ...
                     Compare PASS/FAIL and HIT <rule-id> lines with the previous run.

Check (default: the GameMaster checks of the run-tests skill in server mode, no restart):
  --gm <mode>        unit | server | all  (runs <copy>/.crunch-code/skills/run-tests/scripts/gm-run.mjs)
  --restart          with --gm server/all: keep the restart part (default adds --no-restart)
  -- <argv...>       any other check, run without a shell; {copy} is replaced by the copy's path
                     and {out} by the run's log folder. Example: -- node {copy}/scripts/server-test.js

Options:
  --repo <path>      the repository (default: current folder)
  --work <folder>    absolute path outside the repository (your scratch folder); the copy is <work>/copy
  --reuse            keep an existing <work>/copy made by this script instead of copying again
  --no-baseline      skip the run on the unchanged copy
  --timeout <sec>    stop one run after this many seconds (default 900)
  --dry-run          print the groups and the commands, copy and run nothing
  --help             this text

A path that is not in HEAD (a new file) is removed from the copy for its run, then put back.
Output: the table on screen, <work>/bisect-<time>.md and .json, and each run's output in <work>/runs/.
Exit code: 0 done, 2 wrong arguments.`;

const argv = process.argv.slice(2);
const dash = argv.indexOf('--');
const own = dash >= 0 ? argv.slice(0, dash) : argv;
const custom = dash >= 0 ? argv.slice(dash + 1) : null;
if (!argv.length || own.includes('--help') || own.includes('-h')) {
  console.log(HELP);
  process.exit(argv.length ? 0 : 2);
}
const bad = (m) => {
  console.log(`bisect: ${m}\n\n${HELP}`);
  process.exit(2);
};
const layers = [];
const VALUED = new Set(['--layer', '--file', '--match', '--gm', '--repo', '--work', '--timeout']);
const FLAGS = new Set(['--each-changed', '--restart', '--reuse', '--no-baseline', '--dry-run']);
const parsed = { files: [], flags: new Set(), vals: new Map() };
for (let i = 0; i < own.length; i++) {
  const a = own[i];
  if (VALUED.has(a)) {
    const v = own[++i];
    if (v === undefined || v.startsWith('--')) bad(`${a} needs a value`);
    if (a === '--file') parsed.files.push(v);
    else if (a === '--layer') layers.push(path.resolve(v));
    else parsed.vals.set(a, v);
  } else if (FLAGS.has(a)) {
    parsed.flags.add(a);
  } else {
    bad(`unknown argument: ${a}`);
  }
}
const opt = (n) => parsed.vals.get(n);
const all = (n) => (n === '--file' ? parsed.files : []);
const has = (n) => parsed.flags.has(n);

function realOrResolve(p) {
  const abs = path.resolve(p);
  if (fs.existsSync(abs)) return fs.realpathSync(abs);
  if (path.dirname(abs) === abs) bad('invalid work path');
  return path.join(realOrResolve(path.dirname(abs)), path.basename(abs));
}
const normCmp = (s) => (process.platform === 'win32' ? s.toLowerCase() : s);
const repo = path.resolve(opt('--repo') || process.cwd());
const work = opt('--work');
if (!work || !path.isAbsolute(work)) bad('--work must be an absolute path');
const rel = path.relative(normCmp(realOrResolve(repo)), normCmp(realOrResolve(work)));
if (rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))) bad('--work must be outside the repository');
const copy = path.join(work, 'copy');
const MARK = '.bisect-copy';
const timeoutSec = opt('--timeout') === undefined ? 900 : Number(opt('--timeout'));
if (!Number.isFinite(timeoutSec) || timeoutSec <= 0) bad('--timeout must be a positive number');
const timeout = timeoutSec * 1000;
const gmMode = opt('--gm') || (custom ? null : 'server');
if (gmMode && !['unit', 'server', 'all'].includes(gmMode)) bad('--gm must be unit, server or all');
if (custom && !custom.length) bad('nothing after --');

const git = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'buffer', maxBuffer: 1 << 28 });
const gitText = (...a) => git(...a).toString('utf8');
try {
  gitText('rev-parse', '--git-dir');
} catch {
  bad(`${repo} is not a git repository`);
}
const inHead = (p) => {
  try {
    git('cat-file', '-e', `HEAD:${p}`);
    return true;
  } catch {
    return false;
  }
};

// groups
if (layers.length && (!custom || parsed.files.length || has('--each-changed') || opt('--match') ||
    has('--reuse') || has('--no-baseline') || opt('--gm') || has('--restart'))) {
  bad('--layer requires a custom check and cannot be combined with group or GM options');
}
let groups = all('--file').map((g) => g.split('+').map((s) => s.trim().replace(/\\/g, '/')).filter(Boolean));
if (has('--each-changed')) {
  const changed = gitText('diff', '--name-only', '-z', 'HEAD').split('\0');
  const untracked = gitText('ls-files', '--others', '--exclude-standard', '-z').split('\0');
  const re = opt('--match') ? new RegExp(opt('--match')) : null;
  const list = [...new Set([...changed, ...untracked].filter(Boolean))].filter((p) => !re || re.test(p));
  groups.push(...list.map((p) => [p]));
}
if (!groups.length && !layers.length) bad('give --file, --each-changed or --layer');
for (const g of groups) for (const p of g) {
  if (!fs.existsSync(path.join(repo, p)) && !inHead(p)) bad(`${p} is neither in the working tree nor in HEAD`);
}

const layerLabels = ['HEAD'];
for (const file of layers) layerLabels.push(layerLabels.at(-1) + ' + ' + path.basename(file));
const command = (outDir, root = copy) => {
  if (custom) return custom.map((a) => a.replaceAll('{copy}', root).replaceAll('{out}', outDir));
  const a = [process.execPath, path.join(copy, '.crunch-code', 'skills', 'run-tests', 'scripts', 'gm-run.mjs'), '--repo', copy, '--mode', gmMode, '--out', outDir];
  if (gmMode !== 'unit' && !has('--restart')) a.push('--no-restart');
  return a;
};

if (has('--dry-run')) {
  if (layers.length) {
    console.log('command:', command('<out>', '<out>/copy').join(' '));
    layerLabels.forEach((label, i) => console.log(`run ${i}: ${label}`));
    process.exit(0);
  }
  console.log(`repo: ${repo}\ncopy: ${copy}${has('--reuse') ? ' (reuse)' : ''}`);
  console.log(`command: ${command(path.join(work, 'runs', '<run>')).join(' ')}`);
  if (!has('--no-baseline')) console.log('run 0: baseline (working tree as is)');
  groups.forEach((g, i) => console.log(`run ${i + 1}: HEAD for ${g.map((p) => (inHead(p) ? p : `${p} (new, removed)`)).join(' + ')}`));
  process.exit(0);
}

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const runsDir = path.join(work, 'runs', stamp);
if (layers.length) {
  await compareLayers();
  process.exit(0);
}

// copy
const lsFiles = () => gitText('ls-files', '-co', '--exclude-standard', '-z').split('\0').filter(Boolean);
if (has('--reuse') && fs.existsSync(path.join(copy, MARK))) {
  console.log(`reuse copy: ${copy}`);
} else {
  if (fs.existsSync(copy)) {
    if (!fs.existsSync(path.join(copy, MARK))) bad(`${copy} exists and was not made by this script; pick another --work`);
    fs.rmSync(copy, { recursive: true, force: true });
  }
  fs.mkdirSync(copy, { recursive: true });
  let n = 0;
  for (const p of lsFiles()) {
    const src = path.join(repo, p);
    if (!fs.existsSync(src) || !fs.statSync(src).isFile()) continue; // deleted in the working tree
    fs.mkdirSync(path.dirname(path.join(copy, p)), { recursive: true });
    fs.copyFileSync(src, path.join(copy, p));
    n++;
  }
  fs.writeFileSync(path.join(copy, MARK), `made by worktree-file-bisect from ${repo}\n`);
  console.log(`copied ${n} files to ${copy}`);
}

const toHead = (p) => {
  const dst = path.join(copy, p);
  if (inHead(p)) {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.writeFileSync(dst, git('show', `HEAD:${p}`));
  } else fs.rmSync(dst, { force: true });
};
const toWorktree = (p) => {
  const src = path.join(repo, p);
  const dst = path.join(copy, p);
  if (fs.existsSync(src)) {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
  } else fs.rmSync(dst, { force: true });
};

function killTree(pid) {
  if (!pid) return;
  try {
    if (process.platform === 'win32') execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    else {
      try { process.kill(-pid, 'SIGKILL'); } catch { process.kill(pid, 'SIGKILL'); }
    }
  } catch { /* already gone */ }
}

function spawnTimed(bin, args, cwd, timeoutMs, env = process.env) {
  return new Promise((resolve) => {
    const child = spawn(bin, args, {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      detached: process.platform !== 'win32',
    });
    let out = '';
    const append = (d) => { if (out.length < 32 * 1024 * 1024) out += d.toString('utf8'); };
    child.stdout.on('data', append);
    child.stderr.on('data', append);
    let timedOut = false;
    let done = false;
    const finish = (code, errCode) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ status: code, error: errCode ? { code: errCode } : null, out });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child.pid);
    }, timeoutMs);
    child.on('error', (e) => finish(null, e.code || 'ERR'));
    child.on('close', (code) => finish(timedOut ? null : code, timedOut ? 'ETIMEDOUT' : null));
  });
}

async function compareLayers() {
  const head = gitText('rev-parse', '--verify', 'HEAD').trim();
  const patches = layers.map((file) => fs.readFileSync(file));
  const archive = git('archive', '--format=tar', head);
  const rows = [];
  const table = [`HEAD ${head}`, '', '| layer | exit | PASS / FAIL | HIT | vs previous |', '|---|---|---|---|---|'];
  const cell = (items) => items.map((s) => s.replaceAll('|', '\\|')).join('<br>') || '-';
  for (const [i, label] of layerLabels.entries()) {
    const out = path.join(runsDir, String(i));
    const root = path.join(out, 'copy');
    fs.mkdirSync(out, { recursive: true });
    fs.mkdirSync(root);
    const opts = { cwd: root, stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true };
    try {
      execFileSync('tar', ['-xf', '-'], { ...opts, input: archive });
      for (const input of patches.slice(0, i)) {
        execFileSync('git', ['apply', '--whitespace=nowarn', '-'], { ...opts, input });
      }
    } catch {
      console.error(`Setup failed for ${label}. Check tar and patch order. Comparison stopped.`);
      process.exit(2);
    }
    const data = path.join(out, 'data');
    fs.mkdirSync(data);
    const [bin, ...args] = command(out, root);
    const r = await spawnTimed(bin, args, root, timeout, {
      ...process.env, CRUNCH_DATA_DIR: data, TEMP: out, TMP: out, TMPDIR: out,
    });
    fs.writeFileSync(path.join(out, 'output.txt'), r.out);
    const exit = r.error?.code ?? r.status ?? 'error';
    const lines = r.out.split(/\r?\n/).map((s) => s.trim());
    const checks = lines.filter((s) => /^(PASS|FAIL)\b/.test(s));
    const hits = lines.filter((s) => /^HIT\s+/.test(s)).map((s) => s.slice(4).trim());
    const key = JSON.stringify([exit, checks, hits]);
    const prev = rows.at(-1);
    const valid = checks.length > 0 && (exit === 0 || (typeof exit === 'number' && checks.some((s) => /^FAIL\b/.test(s))));
    const verdict = !valid ? 'ERROR' : !prev ? 'baseline' : !prev.valid ? 'unknown' :
      key === JSON.stringify([prev.exit, prev.checks, prev.hits]) ? 'same' : 'CHANGED';
    rows.push({ head, label, exit, checks, hits, valid, verdict });
    table.push(`| ${cell([label])} | ${exit} | ${cell(checks)} | ${cell(hits)} | ${verdict} |`);
  }
  const report = path.join(work, `bisect-${stamp}`);
  fs.writeFileSync(report + '.json', JSON.stringify(rows, null, 2));
  fs.writeFileSync(report + '.md', table.join('\n'));
  console.log(table.join('\n'), '\nreport:', report + '.md');
}

const runOne = async (label, idx) => {
  const outDir = path.join(runsDir, String(idx));
  fs.mkdirSync(outDir, { recursive: true });
  const [bin, ...args] = command(outDir);
  const t0 = Date.now();
  const r = await spawnTimed(bin, args, copy, timeout);
  const text = r.out || '';
  fs.writeFileSync(path.join(outDir, 'output.txt'), text);
  const fails = [...new Set(text.split(/\r?\n/).filter((l) => /^\s*(SYNTAX )?FAIL\b/.test(l)).map((l) => l.trim().slice(0, 200)))];
  const sum = text.match(/\bchecks \d+, PASS \d+, FAIL (\d+)\b/);
  const exit = r.error?.code === 'ETIMEDOUT' ? 'timeout' : (r.status ?? r.error?.code ?? 'error');
  const res = {
    label,
    exit,
    failCount: sum ? Number(sum[1]) : fails.length,
    fails,
    seconds: Math.round((Date.now() - t0) / 1000),
    output: path.join(outDir, 'output.txt'),
  };
  console.log(`[${idx}] ${label}: exit ${res.exit}, FAIL ${res.failCount}, ${res.seconds}s`);
  return res;
};

const results = [];
const base = has('--no-baseline') ? null : await runOne('baseline (working tree)', 0);
if (base) results.push(base);
for (let i = 0; i < groups.length; i++) {
  const g = groups[i];
  try {
    for (const p of g) toHead(p);
    results.push({ group: g, ...(await runOne(`HEAD: ${g.join(' + ')}`, i + 1)) });
  } finally {
    for (const p of g) toWorktree(p);
  }
}

// table
const escCell = (s) => String(s ?? '').replace(/\|/g, '\\|');
const baseSet = new Set(base?.fails || []);
const rows = results.map((r) => {
  const gone = base && r !== base ? base.fails.filter((f) => !r.fails.includes(f)) : [];
  const added = base && r !== base ? r.fails.filter((f) => !baseSet.has(f)) : [];
  let verdict = '';
  if (base && r !== base) {
    if (r.exit === 0 && r.failCount === 0 && base.failCount > 0) verdict = 'SUSPECT (all FAIL gone)';
    else if (r.exit !== 0 && r.failCount === 0) verdict = `ERROR (exit ${r.exit})`;
    else if (gone.length) verdict = 'PARTLY (some FAIL gone)';
    else if (added.length) verdict = 'new FAIL with HEAD';
    else verdict = 'no change';
  }
  return { ...r, gone, added, verdict };
});
const md = [
  `# worktree-file-bisect ${stamp}`,
  '',
  `command: \`${command('<out>').join(' ')}\``,
  '',
  '| run | exit | FAIL | gone | new | verdict |',
  '|---|---|---|---|---|---|',
  ...rows.map((r) => `| ${escCell(r.label)} | ${r.exit} | ${r.failCount} | ${r.gone.length} | ${r.added.length} | ${r.verdict} |`),
  '',
  ...rows.filter((r) => r.gone.length || r.added.length).flatMap((r) => [`## ${r.label}`, ...r.gone.map((f) => `- gone: ${f}`), ...r.added.map((f) => `- new: ${f}`), '']),
  ...(base?.fails.length ? ['## baseline FAIL lines', ...base.fails.map((f) => `- ${f}`), ''] : []),
].join('\n');
fs.writeFileSync(path.join(work, `bisect-${stamp}.md`), md);
fs.writeFileSync(path.join(work, `bisect-${stamp}.json`), JSON.stringify(rows, null, 2));
console.log(`\n${md}\nreport: ${path.join(work, `bisect-${stamp}.md`)}`);
const sus = rows.filter((r) => r.group && (r.verdict.startsWith('SUSPECT') || r.verdict.startsWith('PARTLY')));
if (sus.length) console.log(`next: read the diff, e.g. git diff HEAD -- ${sus[0].group.join(' ')}`);
