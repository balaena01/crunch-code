#!/usr/bin/env node
// Trial splits of one big class file (web/js/arena.js by default) in copies outside the repository, to see that
// scripts/split-check.mjs --moved passes a correct split and fails a wrong one, and that the correct split still runs
// scripts/simulate.js --coverage without a ReferenceError. The repository is never changed.
//
// Each copy is the commit given by --rev (web/js, web/dev, web/vendor, web/index.html, scripts/simulate.js,
// scripts/lib, package.json, read with git), plus one split of it:
//   good  : methods [--from, --to) -> <name>-selftest.js (class <Class>Selftest, added back with
//           mixin(<Class>, <Class>Selftest)). When the file still has top-level code before the class (the shape before
//           stage A1), that code -> <name>-common.js (exported), as stage A1 did                expect exit 0
//   bad   : the same, but <name>-selftest.js does not import one name the moved methods use     expect exit 1
//   extra : the same as good, plus one extra line inside a moved method (--moved must see it)   expect exit 1
//   deep  : the same as good, plus a bare import of a new module in <name>-selftest.js: the page's module depth grows
//           by one                                                                         expect exit 0 and "warn 6."
//   write : the same as good, plus one line in a moved method that writes a name <name>-selftest.js imports
//           (x = x;): check 7 must see it (check 5 sees the extra line too)            expect exit 1 and "FAIL 7."
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';

const HELP = `node <skill>/scripts/selftest.mjs --out <scratch dir> [options]   (run from the repository folder)
  --out <dir>        where the copies go (required; outside the repository). Each variant: <dir>/<variant>/
  --file <path>      the file to split (default web/js/arena.js)
  --class <Name>     the class in it (default Arena)
  --from <method>    first method moved out (default spawn)
  --to <method>      first method that stays after the moved block (default setDraft)
  --drop <name>      the import the bad variant leaves out (default: the first name from a local file the moved methods use)
  --rev <commit>     the commit the copies are made from, and that split-check compares against (default HEAD)
  --only good,bad    run only these variants (default good,bad,extra,deep,write)
  --no-sim           do not run simulate.js --coverage on the good copy
  --verbose          print every line of split-check, not only ok / FAIL / warn
Exit: 0 every result matched the expectation, 1 one did not, 2 wrong options or the file has no such anchors.`;

const die = (m) => {
  console.error(`selftest: ${m}`);
  process.exit(2);
};
const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) {
  console.log(HELP);
  process.exit(0);
}
const opts = {};
const VAL_FLAGS = new Set(['--out', '--file', '--class', '--from', '--to', '--drop', '--rev', '--only']);
let SIM = true;
let VERBOSE = false;
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--no-sim') { SIM = false; continue; }
  if (a === '--verbose') { VERBOSE = true; continue; }
  if (VAL_FLAGS.has(a)) {
    const v = args[++i];
    if (v === undefined || v.startsWith('-')) die(`missing value for ${a}`);
    opts[a] = v;
    continue;
  }
  die(`unknown option or argument: ${a}`);
}
const opt = (k, d) => (opts[k] !== undefined ? opts[k] : d);
const REPO = process.cwd();
const out = opt('--out');
const FILE = opt('--file', 'web/js/arena.js').replace(/\\/g, '/');
const CLS = opt('--class', 'Arena');
const FROM = opt('--from', 'spawn');
const TO = opt('--to', 'setDraft');
const REV = opt('--rev', 'HEAD');
const VARIANTS = opt('--only', 'good,bad,extra,deep,write').split(',').filter(Boolean);
if (!out) die('--out <dir> is required (see --help)');
if (!VARIANTS.length) die('--only must list at least one variant');
if (!fs.existsSync(path.join(REPO, 'scripts/split-check.mjs'))) die('run it from the repository folder (scripts/split-check.mjs not found)');
function realOrParent(p) {
  const abs = path.resolve(p);
  let cur = abs;
  const tail = [];
  while (!fs.existsSync(cur)) {
    const parent = path.dirname(cur);
    if (parent === cur) break;
    tail.unshift(path.basename(cur));
    cur = parent;
  }
  const baseReal = fs.existsSync(cur) ? fs.realpathSync(cur) : cur;
  return path.join(baseReal, ...tail);
}
function isInsideDir(base, target) {
  const norm = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
  const rel = path.relative(norm(realOrParent(base)), norm(realOrParent(target)));
  return rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel));
}
const outAbs = path.resolve(out);
if (isInsideDir(REPO, outAbs)) die('--out must be outside the repository');
for (const v of VARIANTS) if (!['good', 'bad', 'extra', 'deep', 'write'].includes(v)) die(`unknown variant ${v}`);
const { analyze } = await import(pathToFileURL(path.join(REPO, 'scripts/split-check.mjs')).href);

// the commit's files, read with git into <out>/_rev (one git process for the contents)
// (scripts/lib: simulate.js imports ./lib/test-env.mjs, which imports ./test-paths.mjs)
const TREE = ['web/js', 'web/dev', 'web/vendor', 'web/index.html', 'scripts/simulate.js', 'scripts/lib', 'package.json'];
const revDir = path.join(outAbs, '_rev');
{
  const list = execFileSync('git', ['ls-tree', '-r', '--name-only', REV, '--', ...TREE], { cwd: REPO, encoding: 'utf8', maxBuffer: 64 << 20 }).split('\n').filter(Boolean);
  if (!list.includes(FILE)) die(`${FILE} is not in ${REV}`);
  const buf = execFileSync('git', ['cat-file', '--batch'], { cwd: REPO, input: list.map((p) => `${REV}:${p}\n`).join(''), maxBuffer: 1 << 30 });
  fs.rmSync(revDir, { recursive: true, force: true });
  let i = 0;
  for (const p of list) {
    const nl = buf.indexOf(10, i);
    const m = /^\S+ blob (\d+)$/.exec(buf.toString('utf8', i, nl));
    i = nl + 1;
    if (!m) continue;
    const size = Number(m[1]);
    fs.mkdirSync(path.dirname(path.join(revDir, p)), { recursive: true });
    fs.writeFileSync(path.join(revDir, p), buf.subarray(i, i + size));
    i += size + 1;
  }
}

const base = path.basename(FILE, '.js');
const dir = path.posix.dirname(FILE);
const srcText = fs.readFileSync(path.join(revDir, FILE), 'utf8').replace(/\r\n/g, '\n');
const src = srcText.split('\n');
const A = analyze(srcText);
const classAt = src.findIndex((l) => new RegExp(`^(?:export\\s+)?class ${CLS}\\b`).test(l));
const anchor = (nm) => src.findIndex((l) => new RegExp(`^ {2}(?:async |static |get |set )?${nm}\\(`).test(l));
const a = anchor(FROM);
const b = anchor(TO);
if (classAt < 0) die(`no "class ${CLS}" in ${FILE} at ${REV}`);
if (a < 0 || b < 0 || b <= a) die(`methods ${FROM} .. ${TO} not found in this order in ${FILE} at ${REV} (pick others with --from / --to)`);
const moved = src.slice(a, b);
const movedText = moved.join('\n');
const usedIn = (n, text) => new RegExp(`(?<![\\w$.])${n.replace(/\$/g, '\\$')}(?![\\w$])`).test(text);

// the shape before stage A1: top-level code before the class goes to <name>-common.js, as A1 did
const topNames = [...A.top.keys()].filter((n) => n !== CLS);
const OLD = topNames.length > 0;
const lastImport = src.reduce((k, l, i) => (i < classAt && /^import /.test(l) ? i : k), -1);
const importLines = src.slice(0, lastImport + 1);
const commonBody = OLD ? src.slice(lastImport + 1, classAt) : [];
const DECL = /^(?:export\s+)?(?:async\s+)?(?:function\*?|const|let|class)\s+([A-Za-z_$][\w$]*)/;
const names = commonBody.map((l) => (l.match(DECL) || [])[1]).filter(Boolean);
const exportedBefore = commonBody.filter((l) => /^export /.test(l)).map((l) => (l.match(DECL) || [])[1]).filter(Boolean);
// the names the moved methods use: top-level names (old shape) or imports of the file (today's shape)
const usedTop = names.filter((n) => usedIn(n, movedText));
const usedImports = [...A.imports.keys()].filter((n) => usedIn(n, movedText));
const localImports = usedImports.filter((n) => String(A.imports.get(n).from || '').startsWith('.'));
const DROP = opt('--drop', OLD ? usedTop[0] : localImports[0] || usedImports[0]);
const dropOk = OLD ? usedTop.includes(DROP) : usedImports.includes(DROP);
if (VARIANTS.includes('bad') && (!DROP || !dropOk)) die(`the moved methods use none of the shared names${DROP ? ` (or not ${DROP})` : ''}; pick other --from/--to`);
// the name the write variant writes: imported by <name>-selftest.js, and no parameter or local of the moved methods
// has its spelling (that one would be another name)
const WRITE = (OLD ? usedTop : usedImports).find((n) => !usedIn(n, moved[0]) && !new RegExp(`(?:let|const|var|function|class)\\s+${n.replace(/\$/g, '\\$')}(?![\\w$])`).test(movedText));
if (VARIANTS.includes('write') && !WRITE) die('the moved methods use no shared name that the write variant can write; pick other --from/--to');

// import statements for some imported names of the file, grouped by module
const importsFor = (list) => {
  const byFrom = new Map();
  for (const n of list) {
    const im = A.imports.get(n);
    if (!byFrom.has(im.from)) byFrom.set(im.from, { def: null, ns: null, named: [] });
    const g = byFrom.get(im.from);
    if (im.name === 'default') g.def = n;
    else if (im.name === '*') g.ns = n;
    else g.named.push(im.name === n ? n : `${im.name} as ${n}`);
  }
  const outLines = [];
  for (const [from, g] of byFrom) {
    if (g.ns) outLines.push(`import ${g.def ? `${g.def}, ` : ''}* as ${g.ns} from '${from}';`);
    if (g.named.length || (g.def && !g.ns)) outLines.push(`import ${[g.def && !g.ns ? g.def : '', g.named.length ? `{ ${g.named.join(', ')} }` : ''].filter(Boolean).join(', ')} from '${from}';`);
  }
  return outLines;
};

const MIXIN = [
  '// copy the methods of each source class onto the target class (refuses a name the target has already)',
  'export function mixin(Target, ...Sources) {',
  '  for (const S of Sources) {',
  '    for (const k of Object.getOwnPropertyNames(S.prototype)) {',
  "      if (k === 'constructor') continue;",
  '      if (Object.prototype.hasOwnProperty.call(Target.prototype, k)) throw new Error(`mixin: ${Target.name}.${k} exists already`);',
  '      Object.defineProperty(Target.prototype, k, Object.getOwnPropertyDescriptor(S.prototype, k));',
  '    }',
  '  }',
  '  return Target;',
  '}',
  '',
].join('\n');

function build(variant) {
  const root = path.join(outAbs, variant);
  fs.rmSync(root, { recursive: true, force: true });
  fs.cpSync(revDir, root, { recursive: true });
  const at = (f) => path.join(root, dir, f);
  const PART = `${CLS}Selftest`;
  let body = moved;
  if (variant === 'extra') body = [body[0], '    void 0;', ...body.slice(1)];
  if (variant === 'write') body = [body[0], `    ${WRITE} = ${WRITE};`, ...body.slice(1)];
  const leaf = variant === 'deep' ? ["import './selftest-leaf.js';"] : [];
  if (variant === 'deep') fs.writeFileSync(at('selftest-leaf.js'), 'export const SELFTEST_LEAF = 1;\n');
  const hasMixin = A.imports.has('mixin');
  if (!hasMixin && !fs.existsSync(at('mixin.js'))) fs.writeFileSync(at('mixin.js'), MIXIN);
  let main;
  if (OLD) {
    const common = [...importLines, ...commonBody.map((l) => (DECL.test(l) && !/^export /.test(l) ? `export ${l}` : l))];
    fs.writeFileSync(at(`${base}-common.js`), `${common.join('\n')}\n`);
    const partNames = variant === 'bad' ? names.filter((n) => n !== DROP) : names;
    fs.writeFileSync(at(`${base}-selftest.js`), [...importLines, `import { ${partNames.join(', ')} } from './${base}-common.js';`, ...leaf, '', `export class ${PART} {`, ...body, '}', ''].join('\n'));
    main = [
      ...importLines,
      `import { ${names.join(', ')} } from './${base}-common.js';`,
      ...(exportedBefore.length ? [`export { ${exportedBefore.join(', ')} } from './${base}-common.js';`] : []),
      ...(hasMixin ? [] : ["import { mixin } from './mixin.js';"]),
      `import { ${PART} } from './${base}-selftest.js';`,
      '',
      ...src.slice(classAt, a),
      ...src.slice(b),
    ];
  } else {
    const partNames = variant === 'bad' ? usedImports.filter((n) => n !== DROP) : usedImports;
    fs.writeFileSync(at(`${base}-selftest.js`), [...importsFor(partNames), ...leaf, '', `export class ${PART} {`, ...body, '}', ''].join('\n'));
    main = [...(hasMixin ? [] : ["import { mixin } from './mixin.js';"]), `import { ${PART} } from './${base}-selftest.js';`, ...src.slice(0, a), ...src.slice(b)];
  }
  let end = main.length - 1; // the class ends with the last line "}" at column 0
  while (end > 0 && main[end] !== '}') end--;
  main.splice(end + 1, 0, `mixin(${CLS}, ${PART});`);
  fs.writeFileSync(at(`${base}.js`), main.join('\n'));
  return root;
}

// the result of a run: the exit code, ", warn 6" when split-check warned that the module depth grew, ", FAIL 7" when
// it found a write to an imported name
const EXPECT = { good: '0', bad: '1', extra: '1', deep: '0, warn 6', write: '1, FAIL 7' };
const rows = [];
console.log(`selftest: ${FILE} at ${REV} (${OLD ? 'top-level code before the class: it goes to ' + base + '-common.js too' : 'no top-level code before the class'}), ${CLS}.${FROM} .. ${TO} (${b - a} lines) -> ${base}-selftest.js; bad drops ${DROP || '-'}; write writes ${WRITE || '-'}`);
for (const v of VARIANTS) {
  const root = build(v);
  const r = spawnSync(process.execPath, ['scripts/split-check.mjs', FILE, '--rev', REV, '--root', root, '--moved'], { cwd: REPO, encoding: 'utf8', maxBuffer: 64 << 20 });
  const text = `${r.stdout || ''}${r.stderr || ''}`;
  console.log(`\n== ${v}  (${root})`);
  for (const l of text.split('\n')) if (VERBOSE || /^(ok|FAIL|warn)\b|split-check:|^\s{7}[+-]|^\s{7}depth/.test(l)) console.log(`  ${l}`);
  rows.push({ variant: v, check: 'split-check --moved', expect: EXPECT[v], exit: `${r.status}${/^warn\s+6\./m.test(text) ? ', warn 6' : ''}${/^FAIL\s+7\./m.test(text) ? ', FAIL 7' : ''}`, note: '' });
  if (v === 'good' && SIM) {
    const s = spawnSync(process.execPath, ['scripts/simulate.js', '--coverage'], { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 });
    const st = `${s.stdout || ''}${s.stderr || ''}`;
    const log = path.join(outAbs, 'sim-good.log');
    fs.writeFileSync(log, st);
    const refErr = (st.match(/ReferenceError[^\n]*/) || [])[0];
    const cov = (st.match(/Arena coverage: [^;\n]*/) || [])[0];
    rows.push({ variant: v, check: 'simulate --coverage', expect: '0', exit: refErr ? 'RefErr' : String(s.status), note: refErr || cov || `log ${log}` });
  }
}

console.log('\nvariant  check                 expect     exit       result    note');
let bad = 0;
for (const r of rows) {
  const ok = r.exit === r.expect;
  if (!ok) bad++;
  console.log(`${r.variant.padEnd(8)} ${r.check.padEnd(21)} ${r.expect.padEnd(10)} ${r.exit.padEnd(10)} ${(ok ? 'OK' : 'MISMATCH').padEnd(9)} ${r.note}`);
}
console.log(bad ? `\n${bad} result(s) did not match: fix those first.` : '\nall results matched.');
process.exit(bad ? 1 : 0);
