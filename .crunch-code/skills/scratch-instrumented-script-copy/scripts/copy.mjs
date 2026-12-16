#!/usr/bin/env node
// Copy a repository script (and, optionally, some of its local helpers) into a scratch folder, so DIAG lines can be
// added to the copy without touching the repository. Every relative module specifier ('./x', '../x') in
//   import ... from '...'   import '...'   import('...')   new URL('...', import.meta.url)
// is rewritten to the absolute file:// URL it pointed to from the original file. Helpers named with --local are
// copied too, and the import that pointed to them points to the copy ('./cdp.mjs') instead. Every copy is checked
// with node --check. A manifest.json records the sources and their SHA-256, so a later run can tell when the
// repository file changed after the copy was made.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';

const HELP = `usage: node copy.mjs <script> --out <dir> [--as <name>] [--local <helper>]... [--force] [--dry]

  <script>         the repository script to copy (e.g. scripts/ultimate-test.mjs), relative to the current folder
  --out <dir>      the scratch folder to copy into (made when missing); must not be inside a git work tree
  --as <name>      file name of the copy (default: the original name)
  --local <file>   a helper the script imports (e.g. scripts/lib/cdp.mjs) to copy beside it, so it can be
                   instrumented too; repeat for more helpers
  --force          overwrite copies that already exist (default: stop, so DIAG lines are not lost)
  --dry            print what would be rewritten; write nothing

Prints each rewritten specifier, the node --check result per copy, and the manifest path.`;

const argv = process.argv.slice(2);
if (!argv.length || argv.includes('--help') || argv.includes('-h')) { console.log(HELP); process.exit(0); }
let src = null, out = null, as = null, force = false, dry = false; const locals = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--out') out = argv[++i];
  else if (a === '--as') as = argv[++i];
  else if (a === '--local') locals.push(argv[++i]);
  else if (a === '--force') force = true;
  else if (a === '--dry') dry = true;
  else if (a.startsWith('--')) { console.error('unknown option ' + a); process.exit(2); }
  else src = a;
}
if (!src || !out) { console.error('need <script> and --out <dir>\n\n' + HELP); process.exit(2); }

const abs = (p) => path.resolve(p);
const srcAbs = abs(src); const outAbs = abs(out);
for (const f of [srcAbs, ...locals.map(abs)]) if (!fs.existsSync(f)) { console.error('missing ' + f); process.exit(2); }

// Refuse an output folder inside a git work tree (the repository must stay unchanged).
for (let d = outAbs; ; d = path.dirname(d)) {
  if (fs.existsSync(path.join(d, '.git'))) { console.error('refused: --out is inside a git work tree (' + d + '); use the scratch folder'); process.exit(2); }
  if (path.dirname(d) === d) break;
}

const localMap = new Map(locals.map((l) => [abs(l), path.basename(l)]));
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const RX = [
  /(\bfrom\s*)(['"])(\.{1,2}\/[^'"]*)\2/g,
  /(\bimport\s*)(['"])(\.{1,2}\/[^'"]*)\2/g,
  /(\bimport\(\s*)(['"])(\.{1,2}\/[^'"]*)\2/g,
  /(\bnew URL\(\s*)(['"])(\.{1,2}\/[^'"]*)\2(?=\s*,\s*import\.meta\.url)/g,
];

function rewrite(file) {
  let text = fs.readFileSync(file, 'utf8'); const changes = [];
  for (const rx of RX) text = text.replace(rx, (m, pre, q, spec) => {
    const target = path.resolve(path.dirname(file), spec);
    let to;
    if (localMap.has(target)) to = './' + localMap.get(target);
    else { to = pathToFileURL(target).href; if (spec.endsWith('/') && !to.endsWith('/')) to += '/'; }
    changes.push(`${spec} -> ${to}`);
    return pre + q + to + q;
  });
  const left = [...text.matchAll(/(['"])(\.{1,2}\/[^'"\n]*\.m?js)\1/g)].map((m) => m[2])
    .filter((s) => ![...localMap.values()].some((n) => s === './' + n));
  return { text, changes, left };
}

const jobs = [[srcAbs, as || path.basename(srcAbs)], ...locals.map((l) => [abs(l), path.basename(l)])];
if (!dry) fs.mkdirSync(outAbs, { recursive: true });
const manifest = { made: new Date().toISOString(), cwd: process.cwd(), files: [] };
let bad = 0;
for (const [from, name] of jobs) {
  const dest = path.join(outAbs, name);
  const { text, changes, left } = rewrite(from);
  console.log(`== ${path.relative(process.cwd(), from)} -> ${dest}`);
  for (const c of changes) console.log('  rewrite ' + c);
  for (const l of left) console.log('  LEFT relative string (not an import; check by hand): ' + l);
  if (dry) continue;
  if (fs.existsSync(dest) && !force) { console.error('  exists (use --force to overwrite; DIAG lines in it would be lost)'); bad++; continue; }
  fs.writeFileSync(dest, text);
  let check = 'ok';
  try { execFileSync(process.execPath, ['--check', dest], { stdio: 'pipe' }); }
  catch (e) { check = 'FAIL ' + String(e.stderr || e.message).split('\n').slice(0, 4).join(' | '); bad++; }
  console.log(`  node --check: ${check}`);
  manifest.files.push({ source: from, copy: dest, sha256: sha(from), lines: text.split('\n').length, rewrites: changes.length });
}
if (!dry && manifest.files.length === jobs.length) {
  fs.writeFileSync(path.join(outAbs, 'manifest.json'), JSON.stringify(manifest, null, 2));
  console.log('manifest: ' + path.join(outAbs, 'manifest.json'));
}
process.exit(bad ? 1 : 0);
