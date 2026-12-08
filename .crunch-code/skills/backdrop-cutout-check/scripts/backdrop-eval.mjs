#!/usr/bin/env node
// Runs pictures with no transparency through maskOf + backdropIssues (server/characters/pipeline.js) and prints a
// table: the made-up cases of scripts/lib/backdrop-checks.mjs, the fake drawing AI's pictures
// (scripts/fixtures/fake-draw.mjs) on each backdrop, and optionally a folder of real PNG / JPEG pictures.
// With --base it runs the same pictures through the last commit's pipeline.js too and prints "base -> now".
// Reads the repository only. The base copy and the data folder go to the OS temp folder and are removed.
// No model is called.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const HELP = `usage: node <skill>/scripts/backdrop-eval.mjs [--repo <path>] [--base] [--images <dir>] [--png <dir>] [--no-fake] [--no-unit]

  --repo <path>   the repository (default: the current folder)
  --base          also run the last commit's pipeline.js (git show HEAD:...) and print "base -> now"
  --images <dir>  also run every .png / .jpg / .jpeg in <dir>. The grid follows the file name:
                  arena-* = 3x2 cells, portrait* = 3x3, anything else = 1 cell
  --png <dir>     write <name>-in.png and <name>-out.png (background in magenta) for each picture (current code)
  --no-fake       skip the fake drawing AI's pictures
  --no-unit       skip the unit checks of scripts/lib/backdrop-checks.mjs
  -h, --help      this text

Columns: bgOut = share of the background taken out, kept = share of the character kept (made-up cases, where the
truth is known); kept% = share of the picture kept (other pictures); hole = the background inside the arm taken out;
mark = the backdropIssues tag (background left / character lost) or '-'. A row with WORSE got worse with the change.`;

const args = process.argv.slice(2);
if (args.includes('-h') || args.includes('--help')) {
  console.log(HELP);
  process.exit(0);
}
const die = (msg) => {
  console.error(`backdrop-eval: ${msg}`);
  process.exit(2);
};
let repoArg = null;
let imagesDir = null;
let pngDir = null;
let withBase = false;
let noFake = false;
let noUnit = false;
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  const take = () => {
    const v = args[++i];
    if (v === undefined || v.startsWith('-')) die(`missing value for ${a}`);
    return v;
  };
  if (a === '--repo') repoArg = take();
  else if (a === '--images') imagesDir = take();
  else if (a === '--png') pngDir = take();
  else if (a === '--base') withBase = true;
  else if (a === '--no-fake') noFake = true;
  else if (a === '--no-unit') noUnit = true;
  else die(`unknown option or argument: ${a}`);
}
const repo = path.resolve(repoArg || process.cwd());
if (!fs.existsSync(path.join(repo, 'server', 'characters', 'pipeline.js'))) {
  die(`not the repository (no server/characters/pipeline.js): ${repo}`);
}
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
if (pngDir && isInsideDir(repo, pngDir)) die('--png must be outside the repository (use your scratch folder)');
if (imagesDir && !fs.existsSync(imagesDir)) die(`--images folder not found: ${imagesDir}`);

const scratchBase = process.env.CRUNCH_SCRATCH && fs.existsSync(process.env.CRUNCH_SCRATCH) ? process.env.CRUNCH_SCRATCH : os.tmpdir();
const tmp = fs.mkdtempSync(path.join(scratchBase, 'crunch-backdrop-eval-'));
process.env.CRUNCH_DATA_DIR = path.join(tmp, 'data');
fs.mkdirSync(process.env.CRUNCH_DATA_DIR);
const imp = (root, rel) => import(pathToFileURL(path.join(root, rel)).href);

// the last commit's server/characters and scripts/fixtures, file by file (git show), into the temp folder
function baseCopy() {
  const root = path.join(tmp, 'base');
  const git = (a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'buffer', maxBuffer: 64 << 20 });
  const files = git(['ls-tree', '-r', '--name-only', 'HEAD', 'server/characters', 'scripts/fixtures']).toString().split('\n').filter(Boolean);
  for (const f of [...files, 'package.json']) {
    fs.mkdirSync(path.join(root, path.dirname(f)), { recursive: true });
    fs.writeFileSync(path.join(root, f), git(['show', `HEAD:${f}`]));
  }
  // an older pipeline.js may keep maskOf (and the rest) private: export them in the temp copy only
  const pf = path.join(root, 'server', 'characters', 'pipeline.js');
  const src = fs.readFileSync(pf, 'utf8');
  const hidden = ['maskOf', 'backdropIssues', 'gridOf'].filter(
    (n) => new RegExp(`^(function|const) ${n}\\b`, 'm').test(src) && !new RegExp(`^export (function|const) ${n}\\b`, 'm').test(src));
  if (hidden.length) {
    fs.writeFileSync(pf, `${src}\nexport { ${hidden.join(', ')} };\n`);
    console.log(`(base: exported ${hidden.join(', ')} in the temp copy of pipeline.js)`);
  }
  return root;
}

const tag = (issues) => issues.map((l) => (l.match(/\(([^)]+)\)/) || [])[1]).join(', ') || '-';
// the mark moved between base and now ('n/a' = the base had no backdropIssues: not counted)
const markMoved = (r) => r.base.mark !== 'n/a' && r.now.mark !== r.base.mark;
const pct = (f) => `${(f * 100).toFixed(1)}%`;
const gridFor = (name) => (/^portrait/i.test(name) ? { cols: 3, rows: 3 } : /^arena-/i.test(name) ? { cols: 3, rows: 2 } : { cols: 1, rows: 1 });

async function load(root) {
  const p = await imp(root, 'server/characters/pipeline.js');
  let decode = null;
  if (fs.existsSync(path.join(root, 'server/characters/image.js'))) decode = (await imp(root, 'server/characters/image.js')).decodeImage;
  const png = await imp(root, 'server/characters/png.js');
  if (!decode) decode = (buf) => (buf[0] === 0x89 ? png.decodePNG(buf) : null);
  let fake = null;
  if (fs.existsSync(path.join(root, 'scripts/fixtures/fake-draw.mjs'))) fake = (await imp(root, 'scripts/fixtures/fake-draw.mjs')).drawAsset;
  if (typeof p.maskOf !== 'function') throw new Error(`no maskOf in ${root}/server/characters/pipeline.js`);
  // backdropIssues is newer than maskOf: without it the mark column shows 'n/a'
  const issues = p.backdropIssues || (() => ['(n/a)']);
  return { maskOf: p.maskOf, backdropIssues: issues, gridOf: p.gridOf || gridFor, decode, decodePNG: png.decodePNG, encodePNG: png.encodePNG, fake };
}

function run(side, img, grid) {
  const t0 = Date.now();
  const mask = grid ? side.maskOf(img, grid) : side.maskOf(img);
  const ms = Date.now() - t0;
  let on = 0;
  for (const v of mask) on += v;
  return { mask, ms, kept: on / mask.length, mark: tag(side.backdropIssues(img, mask)) };
}

function writePng(side, name, img, mask) {
  if (!pngDir) return;
  fs.mkdirSync(pngDir, { recursive: true });
  const cut = { width: img.width, height: img.height, data: Uint8Array.from(img.data) };
  for (let i = 0; i < mask.length; i++) if (!mask[i]) cut.data.set([255, 0, 255, 255], i * 4);
  const safe = name.replace(/[^a-z0-9._-]+/gi, '_');
  fs.writeFileSync(path.join(pngDir, `${safe}-in.png`), side.encodePNG(img));
  fs.writeFileSync(path.join(pngDir, `${safe}-out.png`), side.encodePNG(cut));
}

let worseRows = 0;
let unitFails = 0;
try {
  const now = await load(repo);
  const base = withBase ? await load(baseCopy()) : null;
  const both = (f) => (base ? `${f(base)} -> ${f(now)}` : f(now));

  // 1. the made-up cases (the truth is known pixel by pixel)
  const casesFile = path.join(repo, 'scripts', 'lib', 'backdrop-checks.mjs');
  if (fs.existsSync(casesFile)) {
    const { backdropCases, scoreCase } = await import(pathToFileURL(casesFile).href);
    console.log(`== made-up cases (scripts/lib/backdrop-checks.mjs)${base ? '  [base -> now]' : ''}`);
    console.log('case | want | bgOut | kept | hole | mark | ms');
    for (const c of backdropCases()) {
      const r = { now: run(now, c.img) };
      if (base) r.base = run(base, c.img);
      const s = { now: scoreCase(c, r.now.mask) };
      if (base) s.base = scoreCase(c, r.base.mask);
      const hole = (k) => (c.hole ? (s[k].holeOut ? 'out' : 'left') : '-');
      const cell = (f) => (base ? `${f('base')} -> ${f('now')}` : f('now'));
      let bad = '';
      if (base && (s.now.bgOut < s.base.bgOut - 0.01 || s.now.chKept < s.base.chKept - 0.01 || (c.hole && s.base.holeOut && !s.now.holeOut) || markMoved(r))) {
        bad = '  WORSE?';
        if (s.now.bgOut < s.base.bgOut - 0.01 || s.now.chKept < s.base.chKept - 0.01 || (c.hole && s.base.holeOut && !s.now.holeOut)) bad = '  WORSE';
        else bad = '  CHANGED';
      }
      if (bad === '  WORSE') worseRows++;
      console.log(`${c.name} | ${c.want} | ${cell((k) => pct(s[k].bgOut))} | ${cell((k) => pct(s[k].chKept))} | ${cell(hole)} | ${cell((k) => r[k].mark)} | ${cell((k) => r[k].ms)}${bad}`);
      writePng(now, `case-${c.name}`, c.img, r.now.mask);
    }
  } else console.log('== made-up cases: scripts/lib/backdrop-checks.mjs not found, skipped');

  // 2. the fake drawing AI's opaque pictures, each layout on each backdrop
  if (!noFake && now.fake) {
    console.log(`\n== fake drawing AI (scripts/fixtures/fake-draw.mjs)${base ? '  [base -> now]' : ''}`);
    console.log('asset | backdrop | kept% | mark | ms');
    for (const asset of ['cutin-go', 'arena-idle', 'portrait']) {
      for (const bd of [null, 'magenta', 'checker', 'busy']) {
        const img = now.decodePNG(now.fake(asset, bd));
        const r = { now: run(now, img, now.gridOf(asset)) };
        if (base) r.base = run(base, img, base.gridOf(asset));
        const changed = base && (Math.abs(r.now.kept - r.base.kept) > 0.01 || markMoved(r)) ? '  CHANGED' : '';
        console.log(`${asset} | ${bd || 'transparent'} | ${both((s) => pct(r[s === base ? 'base' : 'now'].kept))} | ${both((s) => r[s === base ? 'base' : 'now'].mark)} | ${both((s) => r[s === base ? 'base' : 'now'].ms)}${changed}`);
        writePng(now, `fake-${asset}-${bd || 'transparent'}`, img, r.now.mask);
      }
    }
  }

  // 3. real pictures from a folder
  if (imagesDir) {
    const files = fs.readdirSync(imagesDir).filter((f) => /\.(png|jpe?g)$/i.test(f)).sort();
    console.log(`\n== pictures in ${path.basename(path.resolve(imagesDir))}/ (${files.length})${base ? '  [base -> now]' : ''}`);
    console.log('file | grid | alpha | kept% | mark | ms');
    for (const f of files) {
      const img = now.decode(fs.readFileSync(path.join(imagesDir, f)));
      if (!img) {
        console.log(`${f} | could not decode`);
        continue;
      }
      let clear = 0;
      for (let i = 3; i < img.data.length; i += 4) if (img.data[i] < 128) clear++;
      const g = gridFor(f);
      const r = { now: run(now, img, g) };
      if (base) r.base = run(base, img, g);
      const changed = base && (Math.abs(r.now.kept - r.base.kept) > 0.01 || markMoved(r)) ? '  CHANGED' : '';
      const k = (s) => r[s === base ? 'base' : 'now'];
      console.log(`${f} | ${g.cols}x${g.rows} | ${clear > img.width * img.height * 0.05 ? 'yes' : 'no'} | ${both((s) => pct(k(s).kept))} | ${both((s) => k(s).mark)} | ${both((s) => k(s).ms)}${changed}`);
      writePng(now, `img-${f}`, img, r.now.mask);
    }
  }

  // 4. the unit checks (current code only; the same checks as scripts/server-test.js)
  if (!noUnit && fs.existsSync(casesFile)) {
    const { backdropUnitChecks } = await import(pathToFileURL(casesFile).href);
    const fails = [];
    let n = 0;
    await backdropUnitChecks({ check: (ok, msg) => { n++; if (!ok) fails.push(msg); } });
    console.log(`\nunit checks: ${n} run, ${fails.length ? `${fails.length} FAILED\n  ${fails.join('\n  ')}` : 'all passed'}`);
    unitFails = fails.length;
  }
  if (base) console.log(`\nWORSE rows: ${worseRows}`);
  if (pngDir) console.log(`pictures written to ${pngDir}`);
} finally {
  try {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch (e) {
    console.error(`(could not remove ${tmp}: ${e.message})`);
  }
}
process.exit(worseRows || unitFails ? 1 : 0);
