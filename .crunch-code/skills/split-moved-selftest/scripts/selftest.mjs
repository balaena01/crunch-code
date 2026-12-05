#!/usr/bin/env node
// Trial splits of one big class file (web/js/arena.js by default) in copies outside the repository, to see that
// scripts/split-check.mjs --moved passes a correct split and fails a wrong one, and that the correct split still runs
// scripts/simulate.js --coverage without a ReferenceError. The repository is never changed.
//
//   good  : the top-level code before the class -> <name>-common.js (exported), methods [--from, --to) -> <name>-think.js
//           (class <Class>Think, added back with mixin(<Class>, <Class>Think))         expect split-check exit 0
//   bad   : the same, but <name>-think.js does not import one name the moved methods use   expect exit 1
//   extra : the same as good, plus one extra line inside a moved method (--moved must see it) expect exit 1
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

const HELP = `node scripts/selftest.mjs --out <scratch dir> [options]   (run from the repository folder)
  --out <dir>        where the copies go (required; outside the repository). Each variant: <dir>/<variant>/
  --file <path>      the file to split (default web/js/arena.js)
  --class <Name>     the class in it (default Arena)
  --from <method>    first method moved out (default ensureThink)
  --to <method>      first method that stays after the moved block (default ensureWrite)
  --drop <name>      the import the bad variant leaves out (default: the first shared name the moved methods use)
  --rev <commit>     the file before the split, as split-check compares against it (default HEAD)
  --only good,bad    run only these variants (default good,bad,extra)
  --no-sim           do not run simulate.js --coverage on the good copy
  --verbose          print every line of split-check, not only ok / FAIL / warn
Exit: 0 every result matched the expectation, 1 one did not, 2 wrong options or the file has no such anchors.`;

const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) {
  console.log(HELP);
  process.exit(0);
}
const opt = (k, d) => {
  const i = args.indexOf(k);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : d;
};
const REPO = process.cwd();
const out = opt('--out');
const FILE = opt('--file', 'web/js/arena.js').replace(/\\/g, '/');
const CLS = opt('--class', 'Arena');
const FROM = opt('--from', 'ensureThink');
const TO = opt('--to', 'ensureWrite');
const REV = opt('--rev', 'HEAD');
const VARIANTS = opt('--only', 'good,bad,extra').split(',').filter(Boolean);
const SIM = !args.includes('--no-sim');
const VERBOSE = args.includes('--verbose');
const die = (m) => {
  console.error(`selftest: ${m}`);
  process.exit(2);
};
if (!out) die('--out <dir> is required (see --help)');
if (!fs.existsSync(path.join(REPO, 'scripts/split-check.mjs'))) die('run it from the repository folder (scripts/split-check.mjs not found)');
const outAbs = path.resolve(out);
const rel = path.relative(REPO, outAbs);
if (!rel.startsWith('..') && !path.isAbsolute(rel)) die('--out must be outside the repository');
for (const v of VARIANTS) if (!['good', 'bad', 'extra'].includes(v)) die(`unknown variant ${v}`);

const base = path.basename(FILE, '.js');
const dir = path.posix.dirname(FILE);
const src = execFileSync('git', ['show', `${REV}:${FILE}`], { cwd: REPO, encoding: 'utf8', maxBuffer: 64 << 20 }).split('\n');
const lastImport = src.reduce((k, l, i) => (/^import /.test(l) ? i : k), -1);
const importLines = src.slice(0, lastImport + 1);
const classAt = src.findIndex((l) => new RegExp(`^export class ${CLS}\\b`).test(l));
const a = src.findIndex((l) => new RegExp(`^ {2}${FROM}\\(`).test(l));
const b = src.findIndex((l) => new RegExp(`^ {2}${TO}\\(`).test(l));
if (classAt < 0) die(`no "export class ${CLS}" in ${FILE}`);
if (a < 0 || b < 0 || b <= a) die(`methods ${FROM} .. ${TO} not found in this order in ${FILE}`);
const commonBody = src.slice(lastImport + 1, classAt);
const DECL = /^(?:export\s+)?(?:async\s+)?(?:function\*?|const|let|class)\s+([A-Za-z_$][\w$]*)/;
const names = commonBody.map((l) => (l.match(DECL) || [])[1]).filter(Boolean);
const exportedBefore = commonBody.filter((l) => /^export /.test(l)).map((l) => l.match(DECL)[1]);
const thinkSrc = src.slice(a, b).join('\n');
const used = names.filter((n) => new RegExp(`(?<![\\w$.])${n.replace(/\$/g, '\\$')}(?![\\w$])`).test(thinkSrc));
const DROP = opt('--drop', used[0]);
if (VARIANTS.includes('bad') && (!DROP || !used.includes(DROP))) die(`the moved methods use none of the shared names${DROP ? ` (or not ${DROP})` : ''}; pick other --from/--to`);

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
  for (const d of ['web/js', 'web/dev', 'web/vendor']) if (fs.existsSync(path.join(REPO, d))) fs.cpSync(path.join(REPO, d), path.join(root, d), { recursive: true });
  fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
  fs.copyFileSync(path.join(REPO, 'scripts/simulate.js'), path.join(root, 'scripts/simulate.js'));
  fs.copyFileSync(path.join(REPO, 'package.json'), path.join(root, 'package.json'));
  fs.mkdirSync(path.join(root, dir), { recursive: true });
  const at = (f) => path.join(root, dir, f);

  const common = [...importLines, ...commonBody.map((l) => (DECL.test(l) && !/^export /.test(l) ? `export ${l}` : l))];
  fs.writeFileSync(at(`${base}-common.js`), `${common.join('\n')}\n`);
  let think = src.slice(a, b);
  if (variant === 'extra') think = [think[0], '    void 0;', ...think.slice(1)];
  const thinkNames = variant === 'bad' ? names.filter((n) => n !== DROP) : names;
  fs.writeFileSync(
    at(`${base}-think.js`),
    [...importLines, `import { ${thinkNames.join(', ')} } from './${base}-common.js';`, '', `export class ${CLS}Think {`, ...think, '}', ''].join('\n'),
  );
  if (!fs.existsSync(at('mixin.js'))) fs.writeFileSync(at('mixin.js'), MIXIN);
  const main = [
    ...importLines,
    `import { ${names.join(', ')} } from './${base}-common.js';`,
    ...(exportedBefore.length ? [`export { ${exportedBefore.join(', ')} } from './${base}-common.js';`] : []),
    "import { mixin } from './mixin.js';",
    `import { ${CLS}Think } from './${base}-think.js';`,
    '',
    ...src.slice(classAt, a),
    ...src.slice(b),
  ];
  let end = main.length - 1; // the class ends with the last line "}" at column 0
  while (end > 0 && main[end] !== '}') end--;
  main.splice(end + 1, 0, `mixin(${CLS}, ${CLS}Think);`);
  fs.writeFileSync(at(`${base}.js`), main.join('\n'));
  return root;
}

const EXPECT = { good: 0, bad: 1, extra: 1 };
const rows = [];
console.log(`selftest: ${FILE} (before = ${REV}), ${CLS}.${FROM} .. ${TO} (${b - a} lines) -> ${base}-think.js, ${commonBody.length} lines -> ${base}-common.js; bad drops ${DROP || '-'}`);
for (const v of VARIANTS) {
  const root = build(v);
  const r = spawnSync(process.execPath, ['scripts/split-check.mjs', FILE, '--rev', REV, '--root', root, '--moved'], { cwd: REPO, encoding: 'utf8', maxBuffer: 64 << 20 });
  const text = `${r.stdout || ''}${r.stderr || ''}`;
  console.log(`\n== ${v}  (${root})`);
  for (const l of text.split('\n')) if (VERBOSE || /^(ok|FAIL|warn)\b|split-check:|^\s{7}[+-]/.test(l)) console.log(`  ${l}`);
  rows.push({ variant: v, check: 'split-check --moved', expect: EXPECT[v], exit: r.status, note: '' });
  if (v === 'good' && SIM) {
    const s = spawnSync(process.execPath, ['scripts/simulate.js', '--coverage'], { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 });
    const st = `${s.stdout || ''}${s.stderr || ''}`;
    const log = path.join(outAbs, 'sim-good.log');
    fs.writeFileSync(log, st);
    const refErr = (st.match(/ReferenceError[^\n]*/) || [])[0];
    const cov = (st.match(/Arena coverage: [^;\n]*/) || [])[0];
    rows.push({ variant: v, check: 'simulate --coverage', expect: 0, exit: refErr ? 'RefErr' : s.status, note: refErr || cov || `log ${log}` });
  }
}

console.log('\nvariant  check                 expect  exit    result    note');
let bad = 0;
for (const r of rows) {
  const ok = r.exit === r.expect;
  if (!ok) bad++;
  console.log(`${r.variant.padEnd(8)} ${r.check.padEnd(21)} ${String(r.expect).padEnd(7)} ${String(r.exit).padEnd(7)} ${(ok ? 'OK' : 'MISMATCH').padEnd(9)} ${r.note}`);
}
console.log(bad ? `\n${bad} result(s) did not match: fix those first.` : '\nall results matched.');
process.exit(bad ? 1 : 0);
