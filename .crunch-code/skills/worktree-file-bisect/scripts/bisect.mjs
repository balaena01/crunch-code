// Find which changed files make a check fail. Copy the working tree (tracked + untracked, not ignored) into a work
// folder, then for each group of suspect files put the HEAD version into the copy, run the same check, and put the
// working-tree version back. Prints a table "group -> exit code, FAIL count, FAILs gone, new FAILs" against a baseline
// run on the unchanged copy. The repository is only read (git ls-files, git show, git diff); all writes go to --work.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

const HELP = `Usage: node bisect.mjs --work <folder> [groups] [check] [options]

Groups (one run per group; files in a group are put back to HEAD together):
  --file <a[+b...]>  a group: one path, or several joined with + (repeat --file for more groups)
  --each-changed     one group per changed file (git diff --name-only HEAD, plus untracked files)
  --match <regex>    with --each-changed: only paths that match (for example "^server/")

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
if (!argv.length || argv.includes('--help')) {
  console.log(HELP);
  process.exit(argv.length ? 0 : 2);
}
const dash = argv.indexOf('--');
const own = dash >= 0 ? argv.slice(0, dash) : argv;
const custom = dash >= 0 ? argv.slice(dash + 1) : null;
const opt = (n) => {
  const i = own.indexOf(n);
  return i >= 0 ? own[i + 1] : undefined;
};
const all = (n) => own.flatMap((a, i) => (a === n && own[i + 1] ? [own[i + 1]] : []));
const has = (n) => own.includes(n);
const bad = (m) => {
  console.log(`bisect: ${m}\n\n${HELP}`);
  process.exit(2);
};

const repo = path.resolve(opt('--repo') || process.cwd());
const work = opt('--work');
if (!work || !path.isAbsolute(work)) bad('--work must be an absolute path');
const rel = path.relative(repo, path.resolve(work));
if (!rel || (!rel.startsWith('..') && !path.isAbsolute(rel))) bad('--work must be outside the repository');
const copy = path.join(work, 'copy');
const MARK = '.bisect-copy';
const timeout = Number(opt('--timeout') || 900) * 1000;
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
let groups = all('--file').map((g) => g.split('+').map((s) => s.trim().replace(/\\/g, '/')).filter(Boolean));
if (has('--each-changed')) {
  const changed = gitText('diff', '--name-only', 'HEAD').split('\n');
  const untracked = gitText('ls-files', '--others', '--exclude-standard').split('\n');
  const re = opt('--match') ? new RegExp(opt('--match')) : null;
  const list = [...new Set([...changed, ...untracked].filter(Boolean))].filter((p) => !re || re.test(p));
  groups.push(...list.map((p) => [p]));
}
if (!groups.length) bad('give --file or --each-changed');
for (const g of groups) for (const p of g) {
  if (!fs.existsSync(path.join(repo, p)) && !inHead(p)) bad(`${p} is neither in the working tree nor in HEAD`);
}

const command = (outDir) => {
  if (custom) return custom.map((a) => a.replaceAll('{copy}', copy).replaceAll('{out}', outDir));
  const a = [process.execPath, path.join(copy, '.crunch-code', 'skills', 'run-tests', 'scripts', 'gm-run.mjs'), '--repo', copy, '--mode', gmMode, '--out', outDir];
  if (gmMode !== 'unit' && !has('--restart')) a.push('--no-restart');
  return a;
};

if (has('--dry-run')) {
  console.log(`repo: ${repo}\ncopy: ${copy}${has('--reuse') ? ' (reuse)' : ''}`);
  console.log(`command: ${command(path.join(work, 'runs', '<run>')).join(' ')}`);
  if (!has('--no-baseline')) console.log('run 0: baseline (working tree as is)');
  groups.forEach((g, i) => console.log(`run ${i + 1}: HEAD for ${g.map((p) => (inHead(p) ? p : `${p} (new, removed)`)).join(' + ')}`));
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

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const runsDir = path.join(work, 'runs', stamp);
const runOne = (label, idx) => {
  const outDir = path.join(runsDir, String(idx));
  fs.mkdirSync(outDir, { recursive: true });
  const [bin, ...args] = command(outDir);
  const t0 = Date.now();
  const r = spawnSync(bin, args, { cwd: copy, encoding: 'utf8', timeout, maxBuffer: 1 << 28, windowsHide: true });
  const text = `${r.stdout || ''}${r.stderr || ''}`;
  fs.writeFileSync(path.join(outDir, 'output.txt'), text);
  const fails = [...new Set(text.split(/\r?\n/).filter((l) => /^\s*(SYNTAX )?FAIL\b/.test(l)).map((l) => l.trim().slice(0, 200)))];
  const sum = text.match(/\bFAIL (\d+)\b/);
  const res = {
    label,
    exit: r.error?.code === 'ETIMEDOUT' ? 'timeout' : r.status,
    failCount: sum ? Number(sum[1]) : fails.length,
    fails,
    seconds: Math.round((Date.now() - t0) / 1000),
    output: path.join(outDir, 'output.txt'),
  };
  console.log(`[${idx}] ${label}: exit ${res.exit}, FAIL ${res.failCount}, ${res.seconds}s`);
  return res;
};

const results = [];
const base = has('--no-baseline') ? null : runOne('baseline (working tree)', 0);
if (base) results.push(base);
groups.forEach((g, i) => {
  try {
    for (const p of g) toHead(p);
    results.push({ group: g, ...runOne(`HEAD: ${g.join(' + ')}`, i + 1) });
  } finally {
    for (const p of g) toWorktree(p);
  }
});

// table
const baseSet = new Set(base?.fails || []);
const rows = results.map((r) => {
  const gone = base && r !== base ? base.fails.filter((f) => !r.fails.includes(f)) : [];
  const added = base && r !== base ? r.fails.filter((f) => !baseSet.has(f)) : [];
  const verdict = !base || r === base ? '' : r.failCount === 0 && base.failCount > 0 ? 'SUSPECT (all FAIL gone)' : gone.length ? 'PARTLY (some FAIL gone)' : added.length ? 'new FAIL with HEAD' : 'no change';
  return { ...r, gone, added, verdict };
});
const md = [
  `# worktree-file-bisect ${stamp}`,
  '',
  `command: \`${command('<out>').join(' ')}\``,
  '',
  '| run | exit | FAIL | gone | new | verdict |',
  '|---|---|---|---|---|---|',
  ...rows.map((r) => `| ${r.label} | ${r.exit} | ${r.failCount} | ${r.gone.length} | ${r.added.length} | ${r.verdict} |`),
  '',
  ...rows.filter((r) => r.gone.length || r.added.length).flatMap((r) => [`## ${r.label}`, ...r.gone.map((f) => `- gone: ${f}`), ...r.added.map((f) => `- new: ${f}`), '']),
  ...(base?.fails.length ? ['## baseline FAIL lines', ...base.fails.map((f) => `- ${f}`), ''] : []),
].join('\n');
fs.writeFileSync(path.join(work, `bisect-${stamp}.md`), md);
fs.writeFileSync(path.join(work, `bisect-${stamp}.json`), JSON.stringify(rows, null, 2));
console.log(`\n${md}\nreport: ${path.join(work, `bisect-${stamp}.md`)}`);
const sus = rows.filter((r) => r.group && (r.verdict.startsWith('SUSPECT') || r.verdict.startsWith('PARTLY')));
if (sus.length) console.log(`next: read the diff, e.g. git diff HEAD -- ${sus[0].group.join(' ')}`);
