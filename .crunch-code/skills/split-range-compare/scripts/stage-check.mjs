#!/usr/bin/env node
// One split stage, checked before and after in one table (docs/internal/split-plan.md):
//   1. split-check --moved on the after copy, against HEAD and against the commit before the split (--rev)
//   2. unused imports and re-exports of the split file and its new files (after copy)
//   3. simulate.js --coverage and i18n-check.js in the before copy and the after copy (counts side by side)
//   4. the module graph (files, KB, max depth) of both copies
// It only reads the copies and runs their own test scripts; each command's output goes to a log in --out.
// Page load times (HTTP/1.1 and HTTP/2) are a separate, slower step: scripts/lp-load.mjs.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { graph } from './module-graph.mjs';
import { unusedImports } from './unused-imports.mjs';

const HELP = `node <skill>/scripts/stage-check.mjs --before <copy> --after <copy> --file <path> --rev <commit> [options]

  --before   a copy of the repository before the stage (git archive of the commit before it)
  --after    a copy after the stage (or the repository itself)
  --file     the file being split, relative to the copies (for example web/js/arena.js)
  --rev      the commit before the split started, for the second split-check run (for arena.js: 805cbde~1)
  --repo     the repository (its scripts/split-check.mjs and git; default: the current folder)
  --new      the new files of this stage, comma-separated (default: <name>-*.js beside --file that are not in --before)
  --out      folder for the logs (default: a new folder in the system temp folder)
  --skip-sim do not run simulate.js (it takes about a minute per copy)

Exit code: 0 when every command exits 0 and the module depth did not grow, 1 otherwise, 2 on bad arguments.`;

const a = process.argv.slice(2);
if (a.includes('--help') || a.includes('-h')) { console.log(HELP); process.exit(0); }
const o = { repo: process.cwd(), skipSim: false };
for (let i = 0; i < a.length; i++) {
  const k = a[i];
  if (k === '--skip-sim') o.skipSim = true;
  else if (['--before', '--after', '--file', '--rev', '--repo', '--new', '--out'].includes(k)) {
    const v = a[++i];
    if (v === undefined || v.startsWith('--')) { console.error(`${k} needs a value`); process.exit(2); }
    o[k.slice(2)] = v;
  } else { console.error(`unknown argument: ${k}`); process.exit(2); }
}
for (const k of ['before', 'after', 'file', 'rev']) if (!o[k]) { console.error(`need --${k} (see --help)`); process.exit(2); }
o.before = path.resolve(o.before); o.after = path.resolve(o.after); o.repo = path.resolve(o.repo);
for (const d of [o.before, o.after]) if (!fs.existsSync(path.join(d, o.file))) { console.error(`no ${o.file} in ${d}`); process.exit(2); }
const tmpBase = process.env.CRUNCH_SCRATCH ? path.resolve(process.env.CRUNCH_SCRATCH) : os.tmpdir();
const out = o.out ? path.resolve(o.out) : (fs.mkdirSync(tmpBase, { recursive: true }), fs.mkdtempSync(path.join(tmpBase, 'crunch-stage-check-')));
const realOrResolve = (p) => { try { return fs.realpathSync(path.resolve(p)); } catch { return path.resolve(p); } };
const insideRepo = (p) => {
  const cmp = (s) => (process.platform === 'win32' ? s.toLowerCase() : s);
  const rel = path.relative(cmp(realOrResolve(o.repo)), cmp(realOrResolve(p)));
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
};
if (o.out && insideRepo(out)) { console.error('--out must be outside the repository'); process.exit(2); }
fs.mkdirSync(out, { recursive: true });

// rev must exist (git through execFile, no shell)
try { execFileSync('git', ['rev-parse', '--verify', `${o.rev}^{commit}`], { cwd: o.repo, stdio: 'ignore' }); }
catch { console.error(`--rev ${o.rev} is not a commit in ${o.repo}`); process.exit(2); }

let bad = 0;
const run = (name, cwd, args, counts = true) => {
  const r = spawnSync(process.execPath, args, { cwd, encoding: 'utf8', maxBuffer: 64 << 20 });
  const text = (r.stdout || '') + (r.stderr || '');
  fs.writeFileSync(path.join(out, `${name}.log`), text);
  if (counts && r.status !== 0) bad++;
  return { code: r.status, text };
};
const last = (text, re) => (text.match(re) || [])[0] || '';

// 1. split-check --moved (both vs HEAD and vs --rev count every check)
const sc = path.join(o.repo, 'scripts', 'split-check.mjs');
const s1 = run('split-check-head', o.repo, [sc, o.file, '--moved', '--root', o.after]);
const s2 = run('split-check-rev', o.repo, [sc, o.file, '--moved', '--rev', o.rev, '--root', o.after]);
const moved = last(s1.text, /^(ok|FAIL) +5\.[^\n]*/m);
if (!moved.startsWith('ok') && s1.code === 0) bad++;
console.log('1. split-check --moved (after copy)');
console.log(`   vs HEAD        exit ${s1.code}  ${last(s1.text, /[✓✗] split-check[^\n]*/) || (moved ? `check 5: ${moved.slice(0, 110)}` : 'missing (see the log)')}`);
console.log(`   vs ${o.rev.padEnd(11)} exit ${s2.code}  ${last(s2.text, /[✓✗] split-check[^\n]*/)}`);

// 2. unused imports
const dir = path.dirname(o.file), base = path.basename(o.file, '.js');
const news = o.new ? o.new.split(',').map((s) => s.trim()).filter(Boolean)
  : fs.readdirSync(path.join(o.after, dir)).filter((f) => f.startsWith(base + '-') && f.endsWith('.js') && !fs.existsSync(path.join(o.before, dir, f))).map((f) => path.posix.join(dir.split(path.sep).join('/'), f));
const files = [o.file, ...news];
const rows = await unusedImports(o.repo, files.map((f) => path.join(o.after, f)));
console.log('\n2. imports (after copy)');
console.log('   file                               imported  unused  re-exports  unused names');
rows.forEach((r, i) => console.log(`   ${files[i].padEnd(34)} ${String(r.imported).padStart(8)}  ${String(r.unused.length).padStart(6)}  ${String(r.reexported).padStart(10)}  ${r.unused.join(', ') || '-'}`));

// 3. simulate --coverage and i18n-check, before and after
console.log('\n3. tests              before                       after');
const side = (copy, tag) => {
  const i18n = run(`i18n-${tag}`, copy, [path.join(copy, 'scripts', 'i18n-check.js')]);
  const sim = o.skipSim ? null : run(`simulate-${tag}`, copy, [path.join(copy, 'scripts', 'simulate.js'), '--coverage']);
  const cov = sim && sim.text.match(/Arena coverage: (\d+) of (\d+) methods ran; never called \((\d+)\)/);
  const keys = i18n.text.match(/(\d+) keys × (\d+) languages, (\d+) uses/);
  return {
    i18n: `exit ${i18n.code}${keys ? ` ${keys[1]} keys, ${keys[3]} uses` : ''}`,
    sim: sim ? `exit ${sim.code}${cov ? ` ${cov[1]}/${cov[2]} ran, ${cov[3]} never` : ''}${/ReferenceError/.test(sim.text) ? ' ReferenceError!' : ''}` : 'skipped',
  };
};
const B = side(o.before, 'before'), A = side(o.after, 'after');
console.log(`   i18n-check         ${B.i18n.padEnd(28)} ${A.i18n}`);
console.log(`   simulate --cov     ${B.sim.padEnd(28)} ${A.sim}`);

// 4. module graph
const gb = graph(o.before), ga = graph(o.after);
const deep = ga.maxDepth > gb.maxDepth;
if (deep) bad++;
console.log('\n4. modules from web/js/main.js   before → after');
console.log(`   files       ${gb.modules} → ${ga.modules}`);
console.log(`   KB          ${gb.kb} → ${ga.kb}`);
console.log(`   max depth   ${gb.maxDepth} → ${ga.maxDepth}${deep ? '   <- deeper: a module now comes one step later (keep a bare import in the split file)' : ''}`);
const newDeep = (ga.depths[ga.maxDepth] || []).filter((f) => !(gb.depths[ga.maxDepth] || []).some((g) => g.file === f.file));
if (newDeep.length) console.log(`   new at depth ${ga.maxDepth}: ${newDeep.map((f) => `${f.file} <- ${f.from}`).join(', ')}`);
console.log(`   modulepreload in index.html: ${gb.preloaded.length} → ${ga.preloaded.length}${ga.preloaded.length > gb.preloaded.length ? '   <- added (the plan says not to)' : ''}`);
if (ga.preloaded.length > gb.preloaded.length) bad++;

console.log(`\nlogs: ${out}`);
console.log(bad ? `FAIL: ${bad} problem(s)` : 'ok: every command exit 0, depth not deeper');
process.exit(bad ? 1 : 0);
