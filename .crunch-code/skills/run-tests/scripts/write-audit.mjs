// Static table of where test code writes: every fs write call (rmSync, writeFileSync, unlinkSync, renameSync,
// mkdirSync, ... and the fs/promises forms) in the scanned folders, its target argument, the definition chain of
// the names in that argument, and a class (see --help). Text matching only, no code is run: a row is a lead to
// read, not a proof. Reads files only; writes only the --save file.
import fs from 'node:fs';
import path from 'node:path';

const help = `Usage: node write-audit.mjs [--root <repo>] [--dirs scripts,.crunch-code/skills] [--only <classes>]
                          [--save <file.json>] [--compare <file.json>] [--wide]
Lists fs write calls in .js/.mjs files with their target, definition chain and class.
  --root      repository folder (default: current folder)
  --dirs      folders to scan, comma separated (default: scripts,.crunch-code/skills)
  --only      show only these classes, e.g. DATA,? (the summary still counts all)
  --save      write the rows as JSON (put it in the scratch folder, not the repository)
  --compare   compare with a saved JSON: rows gone, rows new, class changed (keys ignore line numbers)
  --wide      do not cut long targets and chains
Classes (first match wins):
  GUARDED   testPath( / TEST_DATA_DIR / mustBeTestDir( in the target or its chain
  DATA      a data-folder constant (DATA_DIR, GM_ROOT, SKILLS_DIR, ..., homedir) and the file does not run
            after scripts/lib/test-env.mjs; DATA-ENV: the same in a file that does
  TEMP      tmpdir, mkdtemp, TEMP, scratch, --out (beats dataDir / CRUNCH_DATA_DIR, which then count as DATA)
  ARG       a path from the command line (opt(...), argv, o.x)
  REPO      ROOT, __dirname, import.meta.url
  ?         not resolved: read the definition by hand
Exit codes: 0 no DATA rows, 1 DATA rows found, 2 invalid argument.`;

const argv = process.argv.slice(2);
if (argv.includes('--help')) {
  console.log(help);
  process.exit(0);
}
const opts = {};
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--wide') opts.wide = true;
  else if (['--root', '--dirs', '--only', '--save', '--compare'].includes(a) && argv[i + 1]) opts[a.slice(2)] = argv[++i];
  else {
    console.error(`unknown or incomplete argument: ${a}\n\n${help}`);
    process.exit(2);
  }
}
const ROOT = path.resolve(opts.root || process.cwd());
const DIRS = (opts.dirs || 'scripts,.crunch-code/skills').split(',').map((s) => s.trim()).filter(Boolean);
const ONLY = opts.only ? new Set(opts.only.split(',').map((s) => s.trim())) : null;
if (opts.save) {
  const realOrResolve = (p) => { try { return fs.realpathSync(path.resolve(p)); } catch { return path.resolve(p); } };
  const cmp = (s) => (process.platform === 'win32' ? s.toLowerCase() : s);
  const rel = path.relative(cmp(realOrResolve(ROOT)), cmp(realOrResolve(opts.save)));
  if (rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))) {
    console.error('--save must be outside the repository (use the scratch folder)');
    process.exit(2);
  }
}

const SYNC = 'rmSync|rmdirSync|writeFileSync|appendFileSync|unlinkSync|renameSync|mkdirSync|copyFileSync|cpSync|mkdtempSync|symlinkSync|truncateSync|createWriteStream';
const ASYNC = 'writeFile|appendFile|rm|rmdir|unlink|rename|mkdir|copyFile|cp|mkdtemp|truncate';
const CALL = new RegExp(`(?:\\b(?:fs|fsp|fsPromises|promises)\\.)?\\b(${SYNC})\\s*\\(|\\b(?:fs|fsp|fsPromises|promises|fs\\.promises)\\.(${ASYNC})\\s*\\(`, 'g');
const BOTH_ARGS = /^(renameSync|rename)$/;
const SECOND_ARG = /^(copyFileSync|cpSync|symlinkSync|copyFile|cp)$/;

const GUARD = /\btestPath\s*\(|\bTEST_DATA_DIR\b|\bmustBeTestDir\s*\(/;
const DATA_STRONG = /\b(DATA_DIR|DEFAULT_DATA_DIR|GM_ROOT|SKILLS_DIR|SKILLS_ROOT|SKILL_LINKS_ROOT|LINKS_ROOT|SCRATCH_ROOT|SESSIONS_DIR|EQUIP_DIR|EQUIP_IMAGE_DIR|FORGE_DIR|ORCH_DIR|RUNS_DIR|OUTCOME_DIR|TOOL_IMAGE_DIR|PARTNERS_ROOT|WORKTREES_DIR|SWARM_RUNS_DIR|SAVEPOINTS_DIR|LOG_FILE|IMAGE_DIR|userDataDir|homedir)\b/;
const DATA_WEAK = /\b(CRUNCH_DATA_DIR|dataDir)\b/;
const TEMP = /\btmpdir\b|\bmkdtemp(Sync)?\b|\bTEMP\b|\bTMP(DIR)?\b|\bscratch\b|['"]--?out['"]|\bOUT(_DIR)?\b|\bout(Dir)?\b/;
const ARG = /\bopts?\s*\(|\bargv\b|\bargs\b|\bopts?\.\w+|\bo\.\w+/;
const REPO = /\b(ROOT|REPO|HERE|__dirname)\b|import\.meta\.url/;
const SKIP_IDS = new Set('path join resolve dirname basename relative fs fsp os process env const let var new String await true false null undefined recursive force return typeof'.split(' '));

function walk(dir, out) {
  let list;
  try {
    list = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of list) {
    if (e.name === 'node_modules' || e.name === '.git' || e.name === '.lake') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(m?js)$/.test(e.name)) out.push(p);
  }
  return out;
}

// the argument text from the '(' at `at`: 'first' (1st arg), 'second' (2nd arg for copy/symlink destination), or 'both' (rename)
function args(text, at, mode) {
  let depth = 0;
  let quote = '';
  let start = at + 1;
  const parts = [];
  for (let i = at; i < text.length && i < at + 2000; i++) {
    const c = text[i];
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = '';
      continue;
    }
    if (c === '"' || c === "'" || c === '`') quote = c;
    else if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) {
      depth--;
      if (depth === 0) {
        parts.push(text.slice(start, i));
        break;
      }
    } else if (c === ',' && depth === 1) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  const clean = parts.map((s) => s.replace(/\s+/g, ' ').trim());
  if (mode === 'second') return clean[1] ?? clean[0] ?? '';
  if (mode === 'both') return clean.slice(0, 2).join(' , ');
  return clean[0] ?? '';
}

const lineAt = (starts, pos) => {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= pos) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
};

// the definition of `id` nearest before `pos` (else the first one): const/let/var, destructuring, or a plain
// assignment (process.env.X = ...)
function defOf(src, id, pos) {
  const e = id.replace(/\$/g, '\\$');
  const pats = [
    new RegExp(`\\b(?:const|let|var)\\s+${e}\\s*=\\s*([^;\\n]+)`, 'g'),
    new RegExp(`\\b(?:const|let|var)\\s*[\\[{][^\\]}=]*\\b${e}\\b[^\\]}=]*[\\]}]\\s*(?:=|of)\\s*([^;\\n]+)`, 'g'),
    new RegExp(`(?:^|[\\s;(])(?:process\\.env\\.)?${e}\\s*=(?![=>])\\s*([^;\\n]+)`, 'gm'),
  ];
  let best = null;
  for (const re of pats) {
    for (const m of src.matchAll(re)) {
      if (m.index < pos ? !best || best.index > pos || m.index > best.index : !best) best = m;
    }
  }
  return best;
}

// definition chain of the names in `expr`, up to 3 steps: "NAME@line=<rhs>", "NAME=param", "NAME=import <from>"
function chain(src, starts, expr, pos, seen = new Set(), depth = 0) {
  if (depth > 2) return [];
  const out = [];
  for (const id of new Set(expr.replace(/(['"`])(?:\\.|(?!\1).)*\1/g, '').match(/[A-Za-z_$][\w$]*/g) || [])) {
    if (SKIP_IDS.has(id) || seen.has(id)) continue;
    seen.add(id);
    const def = defOf(src, id, pos);
    if (def) {
      const rhs = def[1].trim();
      out.push(`${id}@${lineAt(starts, def.index + def[0].length - def[1].length)}=${rhs}`);
      out.push(...chain(src, starts, rhs, def.index, seen, depth + 1));
      continue;
    }
    const imp = new RegExp(`import\\s*\\{[^}]*\\b${id.replace(/\$/g, '\\$')}\\b[^}]*\\}\\s*from\\s*['"]([^'"]+)['"]`).exec(src);
    if (imp) {
      out.push(`${id}=import ${imp[1]}`);
      continue;
    }
    if (new RegExp(`(?:function\\s*\\w*\\s*\\(|\\()[^)]*\\b${id.replace(/\$/g, '\\$')}\\b[^)]*\\)\\s*(?:=>|\\{)`).test(src)) out.push(`${id}=param`);
  }
  return out;
}

// strong data names beat a temp folder in the chain; weak ones (dataDir, CRUNCH_DATA_DIR) lose to it, because
// tests usually point them at a temp folder
function classify(target, chainText, envFirst) {
  const all = `${target} ${chainText}`;
  const data = envFirst ? 'DATA-ENV' : 'DATA';
  if (GUARD.test(all)) return 'GUARDED';
  if (DATA_STRONG.test(all)) return data;
  if (TEMP.test(all)) return 'TEMP';
  if (DATA_WEAK.test(all)) return data;
  if (ARG.test(all)) return 'ARG';
  if (REPO.test(all)) return 'REPO';
  return '?';
}

const files = DIRS.flatMap((d) => walk(path.join(ROOT, d), []));
const srcOf = new Map(files.map((f) => [f, fs.readFileSync(f, 'utf8')]));
const rel = (f) => path.relative(ROOT, f).replace(/\\/g, '/');

// a file "runs after test-env": its first import is test-env.mjs, or it calls checkDataDir(), or a scanned file
// that does so imports it (one level)
const ownGuard = new Map();
for (const [f, src] of srcOf) {
  const first = /^\s*import\s[^\n]*?['"]([^'"]+)['"]/m.exec(src);
  ownGuard.set(f, (first && /test-env\.mjs$/.test(first[1])) || /\bawait\s+checkDataDir\s*\(|\bcheckDataDir\s*\(\s*\)\s*;/.test(src.replace(/^\s*\/\/.*$/gm, '')));
}
const envFirst = new Map(ownGuard);
for (const [f, src] of srcOf) {
  if (!ownGuard.get(f)) continue;
  for (const m of src.matchAll(/(?:import|from)\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]/g)) {
    const dep = path.resolve(path.dirname(f), m[1]);
    if (srcOf.has(dep)) envFirst.set(dep, true);
  }
}

const rows = [];
for (const [f, src] of srcOf) {
  const starts = [0];
  for (let i = 0; i < src.length; i++) if (src[i] === '\n') starts.push(i + 1);
  for (const m of src.matchAll(CALL)) {
    const line = lineAt(starts, m.index);
    const lineText = src.slice(starts[line - 1], starts[line] ?? src.length);
    const before = lineText.slice(0, m.index - starts[line - 1]);
    if (/^\s*(\/\/|\*)/.test(lineText) || before.includes('//')) continue;
    if (/\bfunction\s+$|\.\s*$/.test(before) && !m[0].includes('.')) continue;
    const call = m[1] || m[2];
    const mode = BOTH_ARGS.test(call) ? 'both' : SECOND_ARG.test(call) ? 'second' : 'first';
    const target = args(src, m.index + m[0].length - 1, mode);
    const ch = chain(src, starts, target, m.index);
    rows.push({ file: rel(f), line, call, target, chain: ch.join(' | '), cls: classify(target, ch.join(' '), envFirst.get(f)) });
  }
}

const cut = (s, n) => (opts.wide || s.length <= n ? s : `${s.slice(0, n - 1)}…`);
const shown = ONLY ? rows.filter((r) => ONLY.has(r.cls)) : rows;
const ORDER = ['DATA', '?', 'DATA-ENV', 'ARG', 'REPO', 'TEMP', 'GUARDED'];
shown.sort((a, b) => ORDER.indexOf(a.cls) - ORDER.indexOf(b.cls) || a.file.localeCompare(b.file) || a.line - b.line);
console.log(['CLASS', 'FILE:LINE', 'CALL', 'TARGET', 'CHAIN'].join('\t'));
for (const r of shown) console.log([r.cls, `${r.file}:${r.line}`, r.call, cut(r.target, 70), cut(r.chain, 110)].join('\t'));

const count = {};
for (const r of rows) count[r.cls] = (count[r.cls] || 0) + 1;
console.log(`\nfiles ${files.length}, write calls ${rows.length}: ${ORDER.map((c) => `${c} ${count[c] || 0}`).join(', ')}`);
const notEnv = [...envFirst].filter(([f, ok]) => !ok && rows.some((r) => r.file === rel(f) && r.cls === 'DATA')).map(([f]) => rel(f));
if (notEnv.length) console.log(`files with DATA rows that do not run after scripts/lib/test-env.mjs: ${notEnv.join(', ')}`);

if (opts.save) {
  fs.mkdirSync(path.dirname(path.resolve(opts.save)), { recursive: true });
  fs.writeFileSync(opts.save, JSON.stringify(rows, null, 1));
  console.log(`saved ${rows.length} rows to ${opts.save}`);
}
if (opts.compare) {
  const indexRows = (list) => {
    const map = new Map();
    const seen = new Map();
    for (const r of list) {
      const base = `${r.file}\u0000${r.call}\u0000${r.target}`;
      const n = seen.get(base) || 0;
      seen.set(base, n + 1);
      map.set(`${base}\u0000${n}`, r);
    }
    return map;
  };
  let old;
  try {
    old = JSON.parse(fs.readFileSync(opts.compare, 'utf8'));
  } catch (e) {
    console.error(`cannot read --compare file: ${e.message}`);
    process.exit(2);
  }
  const before = indexRows(old);
  const after = indexRows(rows);
  const diff = [];
  for (const [k, r] of before) if (!after.has(k)) diff.push(`gone     ${r.cls.padEnd(8)}        ${r.file}:${r.line} ${r.call}(${cut(r.target, 60)})`);
  for (const [k, r] of after) {
    const b = before.get(k);
    if (!b) diff.push(`new      ${r.cls.padEnd(8)}        ${r.file}:${r.line} ${r.call}(${cut(r.target, 60)})`);
    else if (b.cls !== r.cls) diff.push(`changed  ${b.cls.padEnd(8)} -> ${r.cls.padEnd(8)} ${r.file}:${r.line} ${r.call}(${cut(r.target, 60)})`);
  }
  console.log(`\ncompare with ${path.basename(opts.compare)}: ${diff.length ? '' : 'no difference'}`);
  for (const d of diff) console.log(d);
  const oc = {};
  for (const r of old) oc[r.cls] = (oc[r.cls] || 0) + 1;
  console.log(ORDER.map((c) => `${c} ${oc[c] || 0} -> ${count[c] || 0}`).join(', '));
}
process.exit(count.DATA ? 1 : 0);
