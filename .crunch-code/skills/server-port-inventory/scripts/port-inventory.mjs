#!/usr/bin/env node
// Read-only inventory of the Node code: lines per folder, lines per server
// sub-folder (or file), shared imports, and a port candidate column.
// Prints Markdown tables. Writes nothing.
import fs from 'node:fs';
import path from 'node:path';

const HELP = `port-inventory.mjs - count JS lines per folder and list port candidates (read-only)

Usage (run from the repository root):
  node <skill>/scripts/port-inventory.mjs [options]

Options:
  --root <dir>     repository root (default: current folder)
  --dirs <a,b,..>  folders for table 1 (default: server,web/js,kernel,scripts,site)
  --target <dir>   folder split up in tables 2 and 3 (default: server)
  --by group|file  table 2 rows: one per sub-folder (default) or one per file
  --plan <file>    JSON {"server/gm": "移す", "server/harness": "sidecar"} to fill
                   the candidate column; keys are groups or files (file wins)
  --top <n>        rows in table 2 when --by file (default: 40)
  --json           print the data as JSON instead of Markdown
  -h, --help       this help

Tables:
  1. per folder: .js/.mjs files, lines, MB
  2. per target group/file: lines, share, imports used from web/js and kernel,
     other groups it uses (out) and that use it (in), imported by scripts/,
     Node built-ins it needs (child_process, net, http ...), candidate
  3. cross-folder imports: which target files import web/js or kernel files

Candidate column without --plan is a hint only:
  残す(画面と共有)  uses web/js code or is used by web/js / kernel
  sidecar          uses Node built-ins in BUILTIN_HEAVY (child_process/net/http/https/http2/worker_threads/tls/dgram)
  移す?            everything else (pure logic or file I/O)
`;

const args = process.argv.slice(2);
if (args.includes('-h') || args.includes('--help')) { process.stdout.write(HELP); process.exit(0); }
const die = (msg) => { console.error(`port-inventory: ${msg}`); process.exit(2); };
const opts = {};
let AS_JSON = false;
const VAL_FLAGS = new Set(['--root', '--dirs', '--target', '--by', '--plan', '--top']);
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--json') { AS_JSON = true; continue; }
  if (VAL_FLAGS.has(a)) {
    const v = args[++i];
    if (v === undefined || v.startsWith('-')) die(`missing value for ${a}`);
    opts[a] = v;
    continue;
  }
  die(`unknown option or argument: ${a} (see --help)`);
}
const opt = (name, def) => (opts[name] !== undefined ? opts[name] : def);
const ROOT = path.resolve(opt('--root', '.'));
const DIRS = opt('--dirs', 'server,web/js,kernel,scripts,site').split(',').map(s => s.trim()).filter(Boolean);
const TARGET = opt('--target', 'server').replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
const BY = opt('--by', 'group');
if (BY !== 'group' && BY !== 'file') die(`--by wants "group" or "file", got "${BY}"`);
const TOP = Number(opt('--top', '40'));
if (!Number.isInteger(TOP) || TOP < 1) die('--top wants a positive integer');
const planFile = opt('--plan', '');
let PLAN = {};
if (planFile) {
  try { PLAN = JSON.parse(fs.readFileSync(path.resolve(planFile), 'utf8')); }
  catch (e) { die(`cannot read --plan ${planFile}: ${e.message}`); }
}

const SKIP = new Set(['node_modules', '.lake', '.git', 'vendor', '.crunch']);
const rel = p => path.relative(ROOT, p).split(path.sep).join('/');

function walk(dir, out = []) {
  let ents;
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    if (SKIP.has(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(m?js)$/.test(e.name)) out.push(p);
  }
  return out;
}

const cache = new Map();
function stripComments(src) {
  // Blank block and line comments while leaving strings intact so commented-out imports are ignored.
  return src.replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (m) =>
    m.startsWith('/') ? ' ' : m,
  );
}
function info(abs) {
  if (cache.has(abs)) return cache.get(abs);
  const text = fs.readFileSync(abs, 'utf8');
  const lines = text.length ? text.split('\n').length - (text.endsWith('\n') ? 1 : 0) : 0;
  const specs = [];
  const code = stripComments(text);
  const re = /(?:\bimport\s*(?:[^'"()]*?\bfrom\s*)?|\bexport\s+[^'"()]*?\bfrom\s*|\bimport\s*\(\s*)['"]([^'"]+)['"]/g;
  let m;
  while ((m = re.exec(code))) specs.push(m[1]);
  const r = { abs, rel: rel(abs), lines, bytes: Buffer.byteLength(text), specs };
  cache.set(abs, r);
  return r;
}

function resolveSpec(fromAbs, spec) {
  if (!spec.startsWith('.')) return null;
  const base = path.resolve(path.dirname(fromAbs), spec);
  for (const c of [base, base + '.js', base + '.mjs', path.join(base, 'index.js')]) {
    try { if (fs.statSync(c).isFile()) return c; } catch {}
  }
  return null;
}

const BUILTIN_HEAVY = ['child_process', 'net', 'http', 'https', 'http2', 'worker_threads', 'tls', 'dgram'];
const builtinOf = spec => { const s = spec.replace(/^node:/, '').split('/')[0]; return BUILTIN_HEAVY.includes(s) ? s : null; };

// ---- table 1
const t1 = DIRS.map(d => {
  const abs = path.join(ROOT, d);
  if (!fs.existsSync(abs)) return { dir: d, files: 0, lines: 0, mb: 0, missing: true };
  const fs_ = walk(abs).map(info);
  return { dir: d, files: fs_.length, lines: fs_.reduce((a, f) => a + f.lines, 0), mb: fs_.reduce((a, f) => a + f.bytes, 0) / 1048576 };
});

// ---- target groups
const targetAbs = path.join(ROOT, TARGET);
if (!fs.existsSync(targetAbs)) { console.error(`target not found: ${TARGET}`); process.exit(2); }
const tFiles = walk(targetAbs).map(info);
const groupOf = r => {
  const sub = r.slice(TARGET.length + 1).split('/');
  return sub.length > 1 ? `${TARGET}/${sub[0]}` : `${TARGET} (root)`;
};
const keyOf = r => (BY === 'file' ? r : groupOf(r));
const totalLines = tFiles.reduce((a, f) => a + f.lines, 0);

const rows = new Map();
const row = k => {
  if (!rows.has(k)) rows.set(k, { key: k, files: 0, lines: 0, web: 0, kernel: 0, out: new Set(), in: new Set(), scripts: new Set(), builtins: new Set(), webUsers: new Set() });
  return rows.get(k);
};
const cross = [];
const isUnder = (r, d) => r === d || r.startsWith(d + '/');

for (const f of tFiles) {
  const R = row(keyOf(f.rel));
  R.files++; R.lines += f.lines;
  for (const s of f.specs) {
    const b = builtinOf(s);
    if (b) { R.builtins.add(b); continue; }
    const to = resolveSpec(f.abs, s);
    if (!to) continue;
    const tr = rel(to);
    if (isUnder(tr, 'web/js')) { R.web++; cross.push({ from: f.rel, to: tr }); }
    else if (isUnder(tr, 'kernel')) { R.kernel++; cross.push({ from: f.rel, to: tr }); }
    else if (isUnder(tr, TARGET)) {
      const k2 = keyOf(tr);
      if (k2 !== R.key) { R.out.add(k2); row(k2).in.add(R.key); }
    }
  }
}
// who outside the target imports target files (scripts/, web/js, kernel)
for (const d of ['scripts', 'web/js', 'kernel']) {
  const abs = path.join(ROOT, d);
  if (!fs.existsSync(abs) || isUnder(d, TARGET)) continue;
  for (const f of walk(abs).map(info)) {
    for (const s of f.specs) {
      const to = resolveSpec(f.abs, s);
      if (!to) continue;
      const tr = rel(to);
      if (!isUnder(tr, TARGET)) continue;
      const R = row(keyOf(tr));
      if (d === 'scripts') R.scripts.add(f.rel); else R.webUsers.add(f.rel);
    }
  }
}

const candidate = R => {
  if (PLAN[R.key]) return PLAN[R.key];
  if (BY === 'file' && PLAN[groupOf(R.key)]) return PLAN[groupOf(R.key)];
  if (R.web > 0 || R.webUsers.size > 0) return '残す(画面と共有)';
  if (R.builtins.size > 0) return 'sidecar';
  return '移す?';
};

let t2 = [...rows.values()].sort((a, b) => b.lines - a.lines);
if (BY === 'file') t2 = t2.slice(0, TOP);
const t2out = t2.map(R => ({
  key: R.key, files: R.files, lines: R.lines,
  share: totalLines ? +(100 * R.lines / totalLines).toFixed(1) : 0,
  webImports: R.web, kernelImports: R.kernel,
  usesGroups: R.out.size, usedByGroups: R.in.size,
  scriptsImporters: R.scripts.size, outsideImporters: R.webUsers.size,
  builtins: [...R.builtins].sort(), candidate: candidate(R),
}));

if (AS_JSON) {
  process.stdout.write(JSON.stringify({ root: ROOT, target: TARGET, by: BY, totalLines, folders: t1, rows: t2out, cross }, null, 2) + '\n');
  process.exit(0);
}

const out = [];
out.push('## 1. Folders (.js/.mjs)', '', '| folder | files | lines | MB |', '|---|---:|---:|---:|');
for (const r of t1) out.push(`| ${r.dir}${r.missing ? ' (missing)' : ''} | ${r.files} | ${r.lines} | ${r.mb.toFixed(2)} |`);
out.push('', `## 2. ${TARGET} by ${BY} (total ${totalLines} lines in ${tFiles.length} files)`, '');
out.push('| ' + (BY === 'file' ? 'file' : 'group') + ' | files | lines | % | web/js imp | kernel imp | uses grp | used by grp | scripts imp | web/kernel users | node built-ins | candidate |');
out.push('|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---|');
for (const r of t2out) out.push(`| ${r.key} | ${r.files} | ${r.lines} | ${r.share} | ${r.webImports} | ${r.kernelImports} | ${r.usesGroups} | ${r.usedByGroups} | ${r.scriptsImporters} | ${r.outsideImporters} | ${r.builtins.join(' ') || '-'} | ${r.candidate} |`);
if (BY === 'file' && rows.size > TOP) out.push('', `(${rows.size - TOP} more files; raise --top)`);
out.push('', `## 3. ${TARGET} files importing web/js or kernel (${cross.length})`, '');
if (!cross.length) out.push('(none)');
else { out.push('| from | to |', '|---|---|'); for (const c of cross) out.push(`| ${c.from} | ${c.to} |`); }
out.push('', 'candidate: hint only unless --plan sets it. 残す(画面と共有) = shares code with web/js; sidecar = needs Node built-ins (child_process/net/http/https/http2/worker_threads/tls/dgram); 移す? = the rest.');
process.stdout.write(out.join('\n') + '\n');
