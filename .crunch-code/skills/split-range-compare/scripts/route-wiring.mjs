#!/usr/bin/env node
// Read-only: checks the wiring after routes moved out of server/index.js into server/routes/.
// 1 imports in index.js from ./routes/*.js -> export exists, call count, argument names vs parameter names
// 2 '/api/...' strings in the route files -> present in the old index.js (git <rev>), and old paths that went nowhere
// 3 per stage: CR / LF line counts and node --check
// 4 unused imports (scripts/split-check.mjs analyze) and route exports nobody uses, for the next stage
// Nothing in the repository is written. git runs through execFile (no shell).
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { unusedImports } from './unused-imports.mjs';

const HELP = `node <skill>/scripts/route-wiring.mjs [options]

Run from the repository folder.
  --index <file>      the file that calls the routes (default server/index.js)
  --routes <dir>      the folder of route files (default server/routes)
  --rev <rev>         the commit whose index.js is the "before" for the path check (default HEAD)
  --old <file>        read the "before" index.js from this file instead of git
  --stage <n>=<f,f>   a stage and its files (repeatable). Default: index.js and every route file, one stage each
  --out <file.json>   also write the results (unused imports, uncalled exports, ...) as JSON, for the next stage
  --json              print the JSON instead of the tables
Exit code: 0 all ok, 1 a FAIL (missing export, imported but never called, call without import, NEW or LOST path,
node --check failed, mixed CR/LF in one file), 2 bad arguments.`;

const a = process.argv.slice(2);
if (a.includes('--help') || a.includes('-h')) { console.log(HELP); process.exit(0); }
const opt = { index: 'server/index.js', routes: 'server/routes', rev: 'HEAD', old: null, out: null, json: false, stages: [] };
for (let i = 0; i < a.length; i++) {
  const k = a[i];
  const take = () => { if (i + 1 >= a.length) { console.error(`${k} needs a value`); process.exit(2); } return a[++i]; };
  if (k === '--index') opt.index = take();
  else if (k === '--routes') opt.routes = take();
  else if (k === '--rev') opt.rev = take();
  else if (k === '--old') opt.old = take();
  else if (k === '--out') opt.out = take();
  else if (k === '--json') opt.json = true;
  else if (k === '--stage') {
    const [n, fl] = String(take()).split('=');
    if (!n || !fl) { console.error('bad --stage, use name=file,file'); process.exit(2); }
    opt.stages.push({ name: n, files: fl.split(',').filter(Boolean) });
  } else { console.error(`unknown argument: ${k}\n\n${HELP}`); process.exit(2); }
}
if (!fs.existsSync(opt.index) || !fs.existsSync(opt.routes)) { console.error(`not found: ${opt.index} or ${opt.routes} (run from the repository folder)`); process.exit(2); }

const rel = (f) => path.relative(process.cwd(), path.resolve(f)).split(path.sep).join('/');
const read = (f) => fs.readFileSync(f, 'utf8');
const lineOf = (src, idx) => src.slice(0, idx).split('\n').length;
const fails = [];

// Balanced (...) starting at src[open] === '('; returns the inner text.
function parenText(src, open) {
  let d = 0;
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (c === '(') d++;
    else if (c === ')' && --d === 0) return src.slice(open + 1, i);
  }
  return '';
}
function splitTop(s) {
  const out = []; let d = 0, cur = '';
  for (const c of s) {
    if ('({['.includes(c)) d++;
    else if (')}]'.includes(c)) d--;
    if (c === ',' && d === 0) { out.push(cur); cur = ''; } else cur += c;
  }
  if (cur.trim()) out.push(cur);
  return out.map((x) => x.trim()).map((x) => (x.startsWith('{') ? '{…}' : x.replace(/\s+/g, ' ')));
}

const indexSrc = read(opt.index);
const routeFiles = fs.readdirSync(opt.routes).filter((f) => f.endsWith('.js')).sort().map((f) => rel(path.join(opt.routes, f)));
const routeSrc = Object.fromEntries(routeFiles.map((f) => [f, read(f)]));
const routesRel = rel(opt.routes);

// ---- 1. imports -> exports -> calls
const imports = []; // { name, file, line }
const impRe = /import\s*\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/g;
for (const m of indexSrc.matchAll(impRe)) {
  const target = rel(path.join(path.dirname(opt.index), m[2]));
  for (const raw of m[1].split(',')) {
    const name = raw.trim().split(/\s+as\s+/).pop();
    if (name) imports.push({ name, file: target, line: lineOf(indexSrc, m.index), fromRoutes: target.startsWith(routesRel + '/') });
  }
}
const importedNames = new Set(imports.map((i) => i.name));
function exportsOf(src) {
  const names = new Map();
  for (const m of src.matchAll(/^export\s+(?:async\s+)?(?:function\*?|const|let|class)\s+([A-Za-z_$][\w$]*)/gm)) names.set(m[1], m.index);
  for (const m of src.matchAll(/^export\s*\{([^}]*)\}/gm)) for (const r of m[1].split(',')) { const n = r.trim().split(/\s+as\s+/).pop(); if (n) names.set(n, m.index); }
  return names;
}
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/(^|[^:\\])\/\/[^\n]*/g, '$1');
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const indexCode = stripComments(indexSrc);
const wiring = [];
for (const imp of imports.filter((i) => i.fromRoutes)) {
  const src = routeSrc[imp.file];
  const row = { name: imp.name, file: imp.file, importLine: imp.line, exported: false, calls: [], params: null, status: 'ok' };
  if (!src) { row.status = 'FAIL no file'; fails.push(`${imp.name}: ${imp.file} does not exist`); wiring.push(row); continue; }
  const ex = exportsOf(src);
  row.exported = ex.has(imp.name);
  const nameRe = escRe(imp.name);
  const fm = new RegExp(`export\\s+(?:async\\s+)?function\\s+${nameRe}\\s*\\(`).exec(src);
  if (fm) row.params = splitTop(parenText(src, fm.index + fm[0].length - 1));
  for (const m of indexCode.matchAll(new RegExp(`\\b${nameRe}\\s*\\(`, 'g'))) {
    const before = indexCode.slice(Math.max(0, m.index - 20), m.index);
    const args = splitTop(parenText(indexCode, m.index + m[0].length - 1));
    const order = row.params ? args.map((x, i) => (row.params[i] && /^[\w$]+$/.test(row.params[i]) && /^[\w$]+$/.test(x) && row.params[i] !== x ? `${i + 1}:${x}≠${row.params[i]}` : null)).filter(Boolean) : [];
    row.calls.push({ line: lineOf(indexCode, m.index), returned: /return\s+(await\s+)?$/.test(before) || /=\s*(await\s+)?$/.test(before), args, order, countDiffers: !!row.params && args.length !== row.params.length });
  }
  if (!row.exported) { row.status = 'FAIL not exported'; fails.push(`${imp.name}: not exported by ${imp.file}`); }
  else if (!row.calls.length && !/^[A-Z_]+$/.test(imp.name)) { row.status = 'FAIL never called'; fails.push(`${imp.name}: imported at index.js:${imp.line} but never called`); }
  else if (row.calls.some((c) => c.order.length || c.countDiffers)) row.status = 'warn args';
  wiring.push(row);
}
// route-shaped calls in index.js with no import at all
const noImport = [];
for (const m of indexSrc.matchAll(/\b([a-z][\w$]*Route)\s*\(/g)) {
  const n = m[1];
  const isDecl = /function\s+$/.test(indexSrc.slice(Math.max(0, m.index - 12), m.index));
  const declared = new RegExp(`(function|const|let)\\s+${n}\\b`).test(indexSrc);
  if (!importedNames.has(n) && !declared && !isDecl) { noImport.push({ name: n, line: lineOf(indexSrc, m.index) }); fails.push(`${n}: called at index.js:${lineOf(indexSrc, m.index)} without an import`); }
}
// route files nobody imports (index.js or another route file)
const importedFiles = new Set(imports.map((i) => i.file));
for (const f of routeFiles) for (const m of routeSrc[f].matchAll(/from\s*['"](\.[^'"]+)['"]/g)) importedFiles.add(rel(path.join(path.dirname(f), m[1])));
const orphanFiles = routeFiles.filter((f) => !importedFiles.has(f));
for (const f of orphanFiles) fails.push(`${f}: not imported by ${rel(opt.index)} or a route file`);

// ---- 2. paths
const pathsIn = (src) => {
  const clean = stripComments(src);
  const m = new Map();
  for (const x of clean.matchAll(/(['"`])(\/api\/[^'"`$\s]*)/g)) if (!m.has(x[2])) m.set(x[2], lineOf(clean, x.index));
  for (const x of clean.matchAll(/\/\^\\\/api\\\/([A-Za-z0-9_/-]+(?:\\\/[A-Za-z0-9_/-]+)*)/g)) {
    const p = '/api/' + x[1].replace(/\\\//g, '/');
    if (!m.has(p)) m.set(p, lineOf(clean, x.index));
  }
  return m;
};
const oldPaths = new Map();
if (opt.old) {
  for (const [p, line] of pathsIn(read(opt.old))) oldPaths.set(p, `old:${line}`);
} else {
  let oldIndex = '';
  try { oldIndex = execFileSync('git', ['show', `${opt.rev}:${rel(opt.index)}`], { encoding: 'utf8', maxBuffer: 64 << 20 }); }
  catch { console.error(`git show ${opt.rev}:${rel(opt.index)} failed; give --old <file>`); process.exit(2); }
  for (const [p, line] of pathsIn(oldIndex)) oldPaths.set(p, `${line}`);
  // Also include routes already split at --rev so incremental stages on HEAD work cleanly.
  let oldRouteNames = [];
  try {
    oldRouteNames = execFileSync('git', ['ls-tree', '-r', '--name-only', opt.rev, '--', routesRel], { encoding: 'utf8' }).split(/\r?\n/).filter((f) => f.endsWith('.js'));
  } catch {}
  for (const rf of oldRouteNames) {
    try {
      const rs = execFileSync('git', ['show', `${opt.rev}:${rf}`], { encoding: 'utf8', maxBuffer: 64 << 20 });
      for (const [p, line] of pathsIn(rs)) if (!oldPaths.has(p)) oldPaths.set(p, `${path.basename(rf)}:${line}`);
    } catch {}
  }
}
const nowIndexPaths = pathsIn(indexSrc);
const paths = [];
const inRoutes = new Set();
for (const f of routeFiles) for (const [p, line] of pathsIn(routeSrc[f])) {
  inRoutes.add(p);
  const st = oldPaths.has(p) ? 'ok' : 'NEW';
  paths.push({ file: f, line, path: p, status: st, oldLine: oldPaths.get(p) || null, alsoInIndex: nowIndexPaths.has(p) });
  if (st === 'NEW') fails.push(`${p}: in ${f}:${line} but not in ${opt.old || opt.rev + ':' + rel(opt.index)}`);
}
const lost = [...oldPaths].filter(([p]) => !inRoutes.has(p) && !nowIndexPaths.has(p)).map(([p, line]) => ({ path: p, oldLine: line }));
for (const l of lost) fails.push(`${l.path}: was at old index.js:${l.oldLine}, now in neither ${rel(opt.index)} nor ${routesRel}`);

// ---- 3. stages: CR and node --check
const stages = opt.stages.length ? opt.stages : [{ name: 'index', files: [rel(opt.index)] }, ...routeFiles.map((f) => ({ name: path.basename(f, '.js'), files: [f] }))];
const stageRows = [];
for (const s of stages) {
  for (const f of s.files) {
    const r = { stage: s.name, file: rel(f), lf: 0, cr: 0, check: 'ok', error: '' };
    if (!fs.existsSync(f)) { r.check = 'FAIL'; r.error = 'no file'; }
    else {
      const t = read(f);
      r.lf = (t.match(/\n/g) || []).length;
      r.cr = (t.match(/\r\n/g) || []).length;
      // stdin + --input-type=module: the same result in the repository and in a copy without package.json
      try { execFileSync(process.execPath, ['--input-type=module', '--check'], { input: t, stdio: ['pipe', 'ignore', 'pipe'] }); }
      catch (e) {
        r.check = 'FAIL';
        const ls = String(e.stderr || e.message).split('\n').map((x) => x.trim()).filter(Boolean);
        const at = (ls.find((x) => /^\[stdin\]:\d+/.test(x)) || '').replace('[stdin]', 'line');
        r.error = [at, ls.find((x) => /Error/.test(x)) || ls[0]].filter(Boolean).join(' ');
      }
    }
    r.mixed = r.cr > 0 && r.cr !== r.lf;
    if (r.check === 'FAIL') fails.push(`stage ${s.name}: node --check ${r.file}: ${r.error}`);
    if (r.mixed) fails.push(`stage ${s.name}: ${r.file} mixes CRLF (${r.cr}) and LF (${r.lf - r.cr}) lines`);
    stageRows.push(r);
  }
}

// ---- 4. leftovers for the next stage
const repo = process.cwd();
const unused = (await unusedImports(repo, [rel(opt.index), ...routeFiles])).map((u) => ({ file: rel(u.file), unused: u.unused }));
const serverFiles = [];
(function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p); } else if (/\.(m?js)$/.test(e.name)) serverFiles.push(rel(p)); } })(path.dirname(opt.index));
const serverText = Object.fromEntries(serverFiles.map((f) => [f, read(f)]));
const uncalled = [];
for (const f of routeFiles) for (const name of exportsOf(routeSrc[f]).keys()) {
  const users = serverFiles.filter((g) => g !== f && new RegExp(`\\b${name.replace(/\$/g, '\\$')}\\b`).test(serverText[g]));
  const self = (routeSrc[f].match(new RegExp(`\\b${name.replace(/\$/g, '\\$')}\\b`, 'g')) || []).length;
  if (!users.length) uncalled.push({ file: f, name, usesInOwnFile: self - 1 });
}

const result = { index: rel(opt.index), before: opt.old || `${opt.rev}:${rel(opt.index)}`, wiring, noImport, orphanFiles, paths, lost, stages: stageRows, unused, uncalled, fails };
if (opt.out) fs.writeFileSync(opt.out, JSON.stringify(result, null, 2));
if (opt.json) { console.log(JSON.stringify(result, null, 2)); process.exit(fails.length ? 1 : 0); }

console.log(`== 1. wiring: ${rel(opt.index)} -> ${routesRel}/`);
for (const w of wiring) {
  console.log(`${w.status.padEnd(18)} ${w.name.padEnd(16)} ${w.file}  import:${w.importLine}  exported:${w.exported ? 'yes' : 'NO'}  calls:${w.calls.length}`);
  for (const c of w.calls) {
    const note = [c.returned ? '' : 'result not returned/assigned', c.countDiffers ? `args ${c.args.length} vs params ${w.params.length}` : '', c.order.length ? `name differs ${c.order.join(' ')}` : ''].filter(Boolean).join('; ');
    console.log(`    index.js:${c.line}  (${c.args.join(', ')})${note ? '  <- ' + note : ''}`);
  }
  if (w.params) console.log(`    params        (${w.params.join(', ')})`);
}
for (const n of noImport) console.log(`FAIL no import     ${n.name}  index.js:${n.line}`);
for (const f of orphanFiles) console.log(`FAIL not imported  ${f}`);

console.log(`\n== 2. /api/ paths in ${routesRel}/ vs ${result.before}`);
for (const p of paths) console.log(`${p.status.padEnd(4)} ${(p.file + ':' + p.line).padEnd(32)} ${p.path.padEnd(36)} ${p.oldLine ? 'old:' + p.oldLine : '-'}${p.alsoInIndex ? '  (also in index.js now)' : ''}`);
console.log(`${paths.length} path strings, NEW ${paths.filter((p) => p.status === 'NEW').length}`);
if (lost.length) { console.log('LOST (in the old index.js, now in neither index.js nor a route file):'); for (const l of lost) console.log(`  ${l.path}  old:${l.oldLine}`); }
else console.log('LOST 0');

console.log('\n== 3. stages: CR and node --check');
console.log('stage'.padEnd(14) + 'file'.padEnd(32) + 'LF'.padStart(7) + 'CR'.padStart(7) + '  check');
for (const r of stageRows) console.log(r.stage.padEnd(14) + r.file.padEnd(32) + String(r.lf).padStart(7) + String(r.cr).padStart(7) + `  ${r.check}${r.mixed ? ' MIXED-EOL' : ''}${r.error ? '  ' + r.error : ''}`);
const failedStages = [...new Set(stageRows.filter((r) => r.check === 'FAIL' || r.mixed).map((r) => r.stage))];
console.log(`failed stages: ${failedStages.join(', ') || '-'}`);

console.log('\n== 4. for the next stage');
for (const u of unused) if (u.unused.length) console.log(`unused import  ${u.file}: ${u.unused.join(', ')}`);
if (!unused.some((u) => u.unused.length)) console.log('unused import  0');
for (const u of uncalled) console.log(`no user        ${u.file}: export ${u.name} (uses in its own file: ${u.usesInOwnFile})`);
if (!uncalled.length) console.log('no user        0');

console.log(fails.length ? `\nFAIL: ${fails.length}\n  ${fails.join('\n  ')}` : '\nok: wiring, paths, CR and node --check');
process.exit(fails.length ? 1 : 0);
