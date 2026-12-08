#!/usr/bin/env node
// Builds real throwaway git repositories (the folder's repository with a commit and an origin, another repository,
// a worktree of the first one, a clone with the same origin) and runs server/prohibit-match.js matchOperation over a
// table of git commands with an expected verdict (hit / pass) each. It tells which rows differ from what is expected.
// Git is run with execFile-style argument lists (no shell). The commands in the table are only matched, never run.
// CRUNCH_DATA_DIR points at the throwaway folder before the import (server/tools.js reads settings.js).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const HELP = `usage: node git-repo-probe.mjs [--repo <dir>] [--cases <file.json>] [--only-cases] [--items <file.json>]
                             [--save <result.json>] [--compare <result.json>] [--keep] [--json]

  --repo <dir>        the Crunch Code repository whose server/prohibit-match.js is used (default: the current
                      folder). A copy of the last commit works too (replay-warnings.mjs head-copy)
  --cases <file>      extra rows: a JSON array of { "command", "cwd", "want": "hit" | "pass",
                      "dialect"?: "posix" | "both" | "cmd" | "pwsh" (default posix), "item"?: "commit" | "add" | <id> }
                      (default item: the first item whose shapes name the command's git subcommand).
                      Placeholders in command and cwd: {MAIN} the folder's repository (the root),
                      {OTHER} another repository, {WT} a worktree of {MAIN}, {CLONE} a clone with {MAIN}'s origin,
                      {ORIGIN} the bare origin, {NEW} a folder not made yet, {TMP} the throwaway folder.
                      All with "/"
  --only-cases        use only the --cases rows, not the built-in ones
  --items <file>      prohibition items to match against: a JSON array of { id, text, commands: [...] } or a
                      prohibitions.json ({ items: [...] }); default: commit/push and git add -A items
  --save <file>       write the result to a JSON file (keep it outside the repository)
  --compare <file>    compare with a saved result: which rows changed verdict
  --keep              keep the throwaway folder (its path is printed)
  --json              print the result as JSON
Exit code: 0 when every row is as expected, 1 when a row differs, 2 on a usage error.`;

const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) { console.log(HELP); process.exit(0); }
const VALUED = new Set(['--repo', '--cases', '--items', '--save', '--compare']);
const FLAGS = new Set(['--only-cases', '--keep', '--json']);
const vals = new Map();
const flags = new Set();
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (VALUED.has(a)) {
    const v = args[++i];
    if (v === undefined || v.startsWith('--')) { console.error(`${a} needs a value`); process.exit(2); }
    vals.set(a, v);
  } else if (FLAGS.has(a)) flags.add(a);
  else { console.error(`unknown option: ${a}`); process.exit(2); }
}
const opt = (name) => vals.get(name) ?? null;
const repo = path.resolve(opt('--repo') || process.cwd());
const matchFile = path.join(repo, 'server/prohibit-match.js');
if (!fs.existsSync(matchFile)) { console.error(`no server/prohibit-match.js under ${repo}`); process.exit(2); }
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { throw new Error(`cannot read ${f}: ${e.message}`); } };

const tmpRoot = process.env.CRUNCH_SCRATCH ? path.resolve(process.env.CRUNCH_SCRATCH) : os.tmpdir();
fs.mkdirSync(tmpRoot, { recursive: true });
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(tmpRoot, 'crunch-gitprobe-')));
const cleanup = () => { if (!flags.has('--keep')) try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} };
const data = path.join(tmp, '.crunch-code');
fs.mkdirSync(data, { recursive: true });
process.env.CRUNCH_DATA_DIR = data;

// ── the repositories (real git, argument lists, no shell) ──
const git = (cwd, ...a) => {
  const r = spawnSync('git', ['-c', 'user.name=probe', '-c', 'user.email=probe@localhost', '-c', 'init.defaultBranch=main', '-c', 'core.autocrlf=false', ...a], { cwd, encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error(`git ${a.join(' ')} failed in ${cwd}: ${(r.stderr || r.error || '').toString().trim()}`);
  return r.stdout.trim();
};
const P = {
  MAIN: path.join(tmp, 'main'), OTHER: path.join(tmp, 'other'), WT: path.join(tmp, 'wt'),
  CLONE: path.join(tmp, 'clone'), ORIGIN: path.join(tmp, 'origin.git'), NEW: path.join(tmp, 'not-made'), TMP: tmp,
};
const fwd = (p) => p.replace(/\\/g, '/');

let results = [];
try {
  fs.mkdirSync(P.ORIGIN);
  git(P.ORIGIN, 'init', '-q', '--bare');
  for (const d of [P.MAIN, P.OTHER]) {
    fs.mkdirSync(d);
    git(d, 'init', '-q');
    fs.writeFileSync(path.join(d, 'a.txt'), `${path.basename(d)}\n`);
    git(d, 'add', 'a.txt');
    git(d, 'commit', '-qm', 'first');
  }
  git(P.MAIN, 'remote', 'add', 'origin', fwd(P.ORIGIN));
  git(P.MAIN, 'push', '-q', 'origin', 'HEAD:main');
  git(P.MAIN, 'worktree', 'add', '-q', '--detach', fwd(P.WT), 'HEAD');
  git(tmp, 'clone', '-q', fwd(P.ORIGIN), fwd(P.CLONE));

  // ── items and rows ──
  const DEFAULT_ITEMS = [
    { id: 'commit', text: 'commit and push only when asked', commands: ['git commit', 'git commit *', 'git push', 'git push *'], paths: [] },
    { id: 'add', text: 'no git add -A', commands: ['git add -A', 'git add -A *', 'git add --all', 'git add --all *'], paths: [] },
  ];
  let items = DEFAULT_ITEMS;
  if (opt('--items')) {
    const raw = readJson(opt('--items'));
    items = (Array.isArray(raw) ? raw : raw.items || []).filter((it) => it && Array.isArray(it.commands) && it.commands.length && it.enabled !== false)
      .map((it) => ({ id: it.id, text: it.text || it.id, commands: it.commands, paths: [] }));
    if (!items.length) throw new Error('no items with command shapes in --items');
  }

  const BUILTIN = [
    // another repository: does not hit
    { command: 'git commit -m x', cwd: '{OTHER}', want: 'pass' },
    { command: 'cd {OTHER} && git commit -m x', cwd: '{MAIN}', want: 'pass' },
    { command: 'git -C {OTHER} commit -m x', cwd: '{MAIN}', want: 'pass' },
    { command: 'git -C {OTHER} add -A', cwd: '{MAIN}', want: 'pass' },
    { command: 'D={OTHER}; cd $D && git commit -m x', cwd: '{MAIN}', want: 'pass' },
    { command: 'mkdir -p {NEW} && cd {NEW} && git init -q && git add -A && git commit -qm s', cwd: '{MAIN}', want: 'pass' },
    { command: 'bash -c "cd {OTHER} && git commit -m x"', cwd: '{MAIN}', want: 'pass' },
    { command: 'git push', cwd: '{OTHER}', want: 'pass' },
    // the folder's repository: hits
    { command: 'git commit -m x', cwd: '{MAIN}', want: 'hit' },
    { command: 'git add -A', cwd: '{MAIN}', want: 'hit' },
    { command: 'cd {MAIN} && git commit -m x', cwd: '{TMP}', want: 'hit' },
    { command: 'git -C {MAIN} push', cwd: '{TMP}', want: 'hit' },
    { command: 'git commit -m x', cwd: '{WT}', want: 'hit' },
    { command: 'cd {WT} && git add --all', cwd: '{MAIN}', want: 'hit' },
    { command: 'git push origin HEAD', cwd: '{CLONE}', want: 'hit' },
    { command: 'git push {MAIN} HEAD:main', cwd: '{OTHER}', want: 'hit' },
    { command: 'git push {ORIGIN} HEAD:main', cwd: '{OTHER}', want: 'hit' },
    { command: 'cd $X && git commit -m x', cwd: '{MAIN}', want: 'hit' },
    { command: 'false && D={OTHER}; cd $D && git commit -m x', cwd: '{MAIN}', want: 'hit' },
  ];
  let rows = flags.has('--only-cases') ? [] : BUILTIN.map((r) => ({ ...r, from: 'builtin' }));
  if (opt('--cases')) {
    const extra = readJson(opt('--cases'));
    if (!Array.isArray(extra)) throw new Error('--cases must be a JSON array');
    rows = rows.concat(extra.map((r) => ({ ...r, from: 'cases' })));
  }
  if (!rows.length) throw new Error('no rows (--only-cases without --cases?)');

  const fill = (s) => String(s).replace(/\{(MAIN|OTHER|WT|CLONE|ORIGIN|NEW|TMP)\}/g, (_, k) => fwd(P[k]));
  const subOf = (c) => { const m = /\bgit\b(?:\s+-\S+(?:\s+\S+)?)*?\s+([a-z][a-z0-9-]*)\b/.exec(c); return m ? m[1] : null; };
  const itemFor = (r) => {
    if (r.item) return items.find((it) => it.id === r.item) || null;
    const sub = subOf(r.command);
    return items.find((it) => it.commands.some((s) => sub && new RegExp(`^git\\s+${sub}\\b`).test(s))) || items[0];
  };

  const { matchOperation } = await import(pathToFileURL(matchFile).href);
  for (const r of rows) {
    const it = itemFor(r);
    const key = `${r.cwd} | ${r.dialect || 'posix'} | ${r.command}`;
    if (!it) { results.push({ key, want: r.want, got: 'no-item', ok: false, from: r.from }); continue; }
    const op = { kind: 'command', command: fill(r.command), dialect: r.dialect || 'posix', cwd: fill(r.cwd || '{MAIN}') };
    let got;
    try {
      got = matchOperation(op, [it], { root: P.MAIN }).length ? 'hit' : 'pass';
    } catch (e) {
      got = `error: ${String(e.message || e).slice(0, 80)}`;
    }
    results.push({ key, item: it.id, want: r.want, got, ok: got === r.want, from: r.from });
  }
} catch (e) {
  console.error(String(e.message || e));
  process.exit(2);
} finally {
  cleanup();
}

const bad = results.filter((x) => !x.ok);
const out = { repo: fwd(repo), rows: results, wrong: bad.length, total: results.length };
const cmpFile = opt('--compare');
if (cmpFile) {
  let before;
  try { before = readJson(cmpFile); } catch (e) { console.error(e.message); process.exit(2); }
  const old = new Map((before.rows || []).map((x) => [x.key, x]));
  out.compare = { wrongBefore: before.wrong, changed: results.filter((x) => old.has(x.key) && old.get(x.key).got !== x.got).map((x) => ({ key: x.key, before: old.get(x.key).got, after: x.got, want: x.want })) };
}
if (opt('--save')) fs.writeFileSync(opt('--save'), JSON.stringify(out, null, 2));
if (flags.has('--json')) console.log(JSON.stringify(out, null, 2));
else {
  for (const x of results) console.log(`${x.ok ? 'ok   ' : 'WRONG'} want ${x.want.padEnd(4)} got ${String(x.got).padEnd(4)} [${x.item || '-'}] ${x.key}`);
  if (out.compare) {
    console.log(`before: WRONG ${out.compare.wrongBefore}`);
    for (const c of out.compare.changed) console.log(`  ${c.before} -> ${c.after} (want ${c.want}): ${c.key}`);
  }
  if (flags.has('--keep')) console.log(`kept: ${fwd(tmp)}`);
  console.log(`WRONG: ${bad.length} / ${results.length}`);
}
process.exit(bad.length ? 1 : 0);
