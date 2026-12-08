#!/usr/bin/env node
// List the places a built-in prohibition (builtin:<name>, server/prohibitions.js BUILTINS) has to appear,
// and say OK / MISSING for each, next to an existing built-in item to copy from.
// Read-only: it only reads files. Run it from the repository root.
//
//   node <skill>/scripts/builtin-touchpoints.mjs --id builtin:<name> [--like builtin:gamemaster] [--fixed] [--repo .]

import fs from 'node:fs';
import path from 'node:path';

const HELP = `builtin-touchpoints: list the files where a built-in prohibition must appear, with OK / MISSING.

Usage:
  node <skill>/scripts/builtin-touchpoints.mjs --id builtin:<name> [--like <id>] [--fixed] [--repo <dir>] [--json]

  --id     the built-in item to check (e.g. builtin:skills). The "builtin:" prefix may be left out.
  --like   a built-in item that is already done, shown as the one to copy (default: builtin:gamemaster
           when the item is fixed, builtin:skills when it is not; the other one of the pair when --id is it)
  --fixed  check it as a fixed item (cannot be turned off: FIXED_ERR, err.rules.*, the GRIMOIRE note).
           Without it, the BUILTINS line's "fixed: true" decides.
  --repo   the repository root (default: the current folder)
  --json   print the rows as JSON
  --help   this text

Part 1 checks the known places (BUILTINS, approvals.js, i18n, locales, grimoire, rules-checks).
Part 2 counts the id in every file under server, web/js, scripts and docs, next to the --like item:
a file that names the --like item but not the new one is CHECK (read the line; it may be specific to --like).
Nothing is changed. Exit code 0 when no part 1 row is MISSING, 1 when one is, 2 on a usage error.`;

const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) {
  console.log(HELP);
  process.exit(0);
}
const opts = {};
const flags = new Set();
const VAL_FLAGS = new Set(['--id', '--like', '--repo']);
const BOOL_FLAGS = new Set(['--fixed', '--json']);
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (BOOL_FLAGS.has(a)) { flags.add(a); continue; }
  if (VAL_FLAGS.has(a)) {
    const v = args[++i];
    if (v === undefined || v.startsWith('-')) {
      console.error(`builtin-touchpoints: missing value for ${a}`);
      process.exit(2);
    }
    opts[a] = v;
    continue;
  }
  console.error(`builtin-touchpoints: unknown option or argument: ${a}`);
  process.exit(2);
}
const has = (n) => flags.has(`--${n}`);
const opt = (name, def) => (opts[`--${name}`] !== undefined ? opts[`--${name}`] : def);
if (!opt('id')) {
  console.log(HELP);
  process.exit(2);
}

const norm = (s) => (s.startsWith('builtin:') ? s : `builtin:${s}`);
const id = norm(opt('id'));
const repo = path.resolve(opt('repo', '.'));
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const suffix = (x) => x.replace(/^builtin:/, '');

function read(rel) {
  try {
    return fs.readFileSync(path.join(repo, rel), 'utf8');
  } catch {
    return null;
  }
}
// all matches of re in one file → [{ line, text }]
function hits(rel, re) {
  const text = read(rel);
  if (text == null) return null;
  const out = [];
  text.split('\n').forEach((l, i) => {
    if (re.test(l)) out.push({ line: i + 1, text: l.trim().slice(0, 140) });
  });
  return out;
}

const PRO = 'server/prohibitions.js';
const proText = read(PRO);
if (proText == null) {
  console.error(`not a Crunch Code repository (no ${PRO}): ${repo}`);
  process.exit(2);
}
// the BUILTINS entries: id → { line, fixed }
const builtins = new Map();
proText.split('\n').forEach((l, i) => {
  const m = /^\s*\{\s*id:\s*'(builtin:[^']+)'/.exec(l);
  if (m) builtins.set(m[1], { line: i + 1, fixed: /\bfixed:\s*true\b/.test(l) });
});
const fixedErr = new Map();
const fixedErrLine = new Map();
const fe = /const FIXED_ERR\s*=\s*\{([^}]*)\}/.exec(proText);
if (fe) {
  const baseOffset = fe.index;
  for (const m of fe[1].matchAll(/'(builtin:[^']+)'\s*:\s*'([^']+)'/g)) {
    fixedErr.set(m[1], m[2]);
    const line = proText.slice(0, baseOffset + fe[0].indexOf(m[0])).split('\n').length;
    fixedErrLine.set(m[1], line);
  }
}
const fixedConst = (/export const BUILTIN_FIXED\s*=\s*'([^']+)'/.exec(proText) || [])[1] || '';

const fixed = has('fixed') || !!(builtins.get(id) && builtins.get(id).fixed);
const defLike = fixed ? ['builtin:gamemaster', 'builtin:keys'] : ['builtin:skills', 'builtin:instructions'];
const like = norm(opt('like', defLike.find((x) => x !== id)));
if (like === id) {
  console.error('--like must name another built-in item');
  process.exit(2);
}
if (!builtins.has(like)) {
  console.error(`--like ${like} is not in ${PRO} BUILTINS (there: ${[...builtins.keys()].join(', ')})`);
  process.exit(2);
}

// ── part 1: the known places ─────────────────────────────────────────────
// re(x): what must match for item x; min: how many lines (ja + en = 2); when: only for a fixed item
const PLACES = [
  { what: 'BUILTINS entry', file: PRO, re: (x) => new RegExp(`^\\s*\\{\\s*id:\\s*'${esc(x)}'`) },
  { what: 'FIXED_ERR entry (fixed only)', file: PRO, checkFixedErr: true, when: 'fixed' },
  { what: 'err.rules.* for FIXED_ERR (ja + en)', file: 'server/i18n.js', key: (x) => fixedErr.get(x), min: 2, when: 'fixed' },
  { what: 'header comment (what it guards)', file: 'server/approvals.js', re: (x) => new RegExp(`^//\\s+${esc(x)}\\b`) },
  { what: 'hit object (id: ...)', file: 'server/approvals.js', re: (x) => new RegExp(`id:\\s*'${esc(x)}'`) },
  { what: 'push.rule.<id> (ja + en)', file: 'server/i18n.js', re: (x) => new RegExp(`'push\\.rule\\.${esc(x)}'`), min: 2 },
  { what: 'rules.builtin.<name> (ja + en)', file: 'web/js/locales/rules.js', re: (x) => new RegExp(`'rules\\.builtin\\.${esc(suffix(x))}'`), min: 2 },
  { what: 'GRIMOIRE note for a fixed item', file: 'web/js/grimoire.js', re: (x) => new RegExp(`'${esc(x)}'`), when: 'fixed', optional: true },
];

function place(p, x) {
  if (p.checkFixedErr) {
    const ok = fixedErr.has(x);
    return { n: ok ? 1 : 0, first: ok ? `${p.file}:${fixedErrLine.get(x)}` : null };
  }
  if (p.key) {
    const k = x === id || fixedErr.has(x) ? p.key(x) : null;
    if (!k) return { n: 0, first: null };
    const h = hits(p.file, new RegExp(`'${esc(k)}'`)) || [];
    return { n: h.length, first: h[0] ? `${p.file}:${h[0].line}` : null, note: k };
  }
  const h = hits(p.file, p.re(x));
  if (h == null) return { n: 0, first: null, gone: true };
  return { n: h.length, first: h[0] ? `${p.file}:${h[0].line}` : null };
}

const rows = [];
for (const p of PLACES) {
  if (p.when === 'fixed' && !fixed) continue;
  const mine = place(p, id);
  const theirs = place(p, like);
  const need = p.min || 1;
  let status = mine.n >= need ? 'OK' : p.optional ? 'CHECK' : 'MISSING';
  if (p.key && !fixedErr.has(id)) status = 'MISSING';
  rows.push({ part: 1, what: p.what, file: p.file, status, found: mine.n, need, at: mine.first, like: theirs.first, note: mine.note || '' });
}
// the count in rules-checks: builtins.length === N must be the BUILTINS count
const rc = hits('scripts/lib/rules-checks.mjs', /builtins\.length === \d+/) || [];
for (const h of rc) {
  const n = Number(/builtins\.length === (\d+)/.exec(h.text)[1]);
  rows.push({ part: 1, what: `builtins.length === ${n} (BUILTINS has ${builtins.size})`, file: 'scripts/lib/rules-checks.mjs', status: n === builtins.size ? 'OK' : 'MISSING', found: n, need: builtins.size, at: `scripts/lib/rules-checks.mjs:${h.line}`, like: '', note: '' });
}

// ── part 2: every file that names the --like item ────────────────────────
const ROOTS = ['server', 'web/js', 'scripts', 'docs'];
const SKIP = new Set(['node_modules', 'vendor', '.git', 'internal']);
function walk(rel, out) {
  let ents = [];
  try {
    ents = fs.readdirSync(path.join(repo, rel), { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of ents) {
    const r = `${rel}/${e.name}`;
    if (e.isDirectory()) {
      if (!SKIP.has(e.name)) walk(r, out);
    } else if (/\.(m?js|cjs|md)$/.test(e.name)) out.push(r);
  }
  return out;
}
// the id, its push.rule key and its rules.builtin.<name> key
const anyRe = (x) => new RegExp(`${esc(x)}(?![\\w-])|rules\\.builtin\\.${esc(suffix(x))}\\b`);
const files = ROOTS.flatMap((r) => walk(r, []));
for (const f of files) {
  const l = hits(f, anyRe(like)) || [];
  const m = hits(f, anyRe(id)) || [];
  if (!l.length && !m.length) continue;
  rows.push({ part: 2, what: 'names the item', file: f, status: m.length ? 'OK' : 'CHECK', found: m.length, need: l.length, at: m[0] ? `${f}:${m[0].line}` : null, like: l[0] ? `${f}:${l[0].line}` : '', note: '' });
}

if (has('json')) {
  console.log(JSON.stringify({ id, like, fixed, builtins: [...builtins.keys()], BUILTIN_FIXED: fixedConst, rows }, null, 2));
} else {
  console.log(`item: ${id}  (${builtins.has(id) ? `${PRO}:${builtins.get(id).line}` : 'not in BUILTINS yet'})  fixed: ${fixed ? 'yes' : 'no'}  like: ${like}`);
  console.log(`BUILTINS: ${[...builtins.keys()].join(', ')}  |  BUILTIN_FIXED = '${fixedConst}'`);
  for (const part of [1, 2]) {
    console.log(part === 1 ? '\n── part 1: known places' : `\n── part 2: files naming ${like} or ${id} (count: new / like)`);
    for (const r of rows.filter((x) => x.part === part)) {
      const cnt = `${r.found}/${r.need}`;
      const where = r.at || `(copy from ${r.like || '—'})`;
      console.log(`${r.status.padEnd(7)} ${cnt.padStart(5)}  ${r.what.padEnd(44)} ${where}${r.note ? `  [${r.note}]` : ''}`);
    }
  }
  const miss = rows.filter((r) => r.status === 'MISSING').length;
  const check = rows.filter((r) => r.status === 'CHECK').length;
  console.log(`\nMISSING ${miss}, CHECK ${check}, OK ${rows.length - miss - check}`);
}
process.exit(rows.some((r) => r.status === 'MISSING') ? 1 : 0);
