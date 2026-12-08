// Puts the trailer's still pictures (edit.mjs: stills-<lang>-<version>/thumb.png + t<seconds>.png; record.mjs:
// <out>/<lang>/stills/<name>.png) into one numbered sheet PNG, in time / name order, and lists missing or
// unexpected times. Runs ffmpeg with execFile (no shell). Writes nothing but the sheet file.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const HELP = `usage:
  node still-sheet.mjs <stills folder> [--sheet <file.png>] [--expect-from scripts/trailer/timeline.mjs]
                       [--expect 0.6,3.2,...] [--cols 4] [--width 480] [--font <file.ttf>] [--no-label]

  <stills folder>  a folder of PNG stills. t<seconds>.png sort by the seconds (thumb.png counts as 0.0),
                   other names sort by name (01-..., 04a-..., 04b-...)
  --sheet          write the sheet PNG here (without it: only the list and the checks)
  --expect-from    compute expected times from timeline.mjs SHOTS (or edit.mjs, reading sibling timeline.mjs;
                   also supports legacy STILL_AT = [...])
  --expect         the expected times, comma separated (instead of --expect-from)
  --cols           sheet columns (default 4); --width: each picture's width in the sheet (default 480)
  --font           TTF for the labels (default C:/Windows/Fonts/arial.ttf when it is there; else no labels)
  --no-label       no number and name drawn on the pictures
exit code 1 when a time is missing or not expected, or two pictures have the same time.
`;

function parse(argv) {
  const o = { dir: '', sheet: '', expectFrom: '', expect: null, cols: 4, width: 480, font: '', label: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const v = () => {
      if (argv[i + 1] == null) throw new Error(`${a} needs a value`);
      return argv[++i];
    };
    if (a === '--help' || a === '-h') o.help = true;
    else if (a === '--sheet') o.sheet = path.resolve(v());
    else if (a === '--expect-from') o.expectFrom = path.resolve(v());
    else if (a === '--expect') o.expect = v().split(',').map(Number);
    else if (a === '--cols') o.cols = Number(v());
    else if (a === '--width') o.width = Number(v());
    else if (a === '--font') o.font = path.resolve(v());
    else if (a === '--no-label') o.label = false;
    else if (a.startsWith('--')) throw new Error(`unknown option ${a}`);
    else if (!o.dir) o.dir = path.resolve(a);
    else throw new Error('one stills folder only');
  }
  if (!Number.isInteger(o.cols) || o.cols < 1 || !Number.isInteger(o.width) || o.width < 16) throw new Error('--cols >= 1 and --width >= 16 (integers)');
  if (o.expect && o.expect.some((n) => !Number.isFinite(n))) throw new Error('--expect is numbers, comma separated');
  return o;
}

// t03.2.png → 3.2 ; thumb.png → 0 ; anything else → null (sorted by name)
function timeOf(name) {
  if (name === 'thumb.png') return 0;
  const m = name.match(/^t(\d+(?:\.\d+)?)\.png$/);
  return m ? Number(m[1]) : null;
}

function collect(dir) {
  const files = fs.readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.png'));
  const items = files.map((f) => ({ file: path.join(dir, f), name: f, t: timeOf(f) }));
  items.sort((a, b) => {
    if (a.t != null && b.t != null) return a.t - b.t || (a.name === 'thumb.png' ? -1 : 1);
    if (a.t != null) return -1;
    if (b.t != null) return 1;
    return a.name.localeCompare(b.name, 'en', { numeric: true });
  });
  return items;
}

async function expectedTimes(o) {
  if (o.expect) return o.expect;
  if (!o.expectFrom) return null;
  const src = fs.readFileSync(o.expectFrom, 'utf8');
  const m = src.match(/STILL_AT\s*=\s*\[([^\]]*)\]/);
  if (m) return m[1].split(',').map((s) => s.trim()).filter(Boolean).map(Number).filter(Number.isFinite);
  // Current edit.mjs derives still times from sibling timeline.mjs (SHOTS, at, LENGTH).
  const tlPath = path.basename(o.expectFrom) === 'timeline.mjs'
    ? o.expectFrom
    : path.join(path.dirname(o.expectFrom), 'timeline.mjs');
  if (!fs.existsSync(tlPath)) throw new Error(`no STILL_AT = [...] in ${o.expectFrom} and no sibling timeline.mjs`);
  const tl = await import(pathToFileURL(tlPath).href);
  if (!Array.isArray(tl.SHOTS) || typeof tl.at !== 'function' || !Number.isFinite(tl.LENGTH)) {
    throw new Error(`${tlPath} does not export SHOTS, at, LENGTH`);
  }
  return tl.SHOTS.map((s, i) => {
    const t0 = tl.at(s.beat);
    const t1 = i + 1 < tl.SHOTS.length ? tl.at(tl.SHOTS[i + 1].beat) : tl.LENGTH;
    return Math.min(t1 - 0.05, t0 + Math.min(0.5, (t1 - t0) * 0.45));
  });
}

function size(file) {
  const out = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', file], { encoding: 'utf8' });
  const [w, h] = out.trim().split(',').map(Number);
  return { w, h };
}

function defaultFont() {
  const f = 'C:/Windows/Fonts/arial.ttf';
  return fs.existsSync(f) ? f : '';
}

function sheet(items, o) {
  const first = size(items[0].file);
  const W = o.width;
  const H = Math.max(2, Math.round((W * first.h) / first.w / 2) * 2);
  const cols = Math.min(o.cols, items.length);
  const rows = Math.ceil(items.length / cols);
  const font = o.label ? (o.font || defaultFont()) : '';
  if (o.label && !font) console.log('  (no font found: labels are off; give --font <file.ttf>)');
  const parts = items.map((it, i) => {
    let f = `[${i}:v]scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:black,setsar=1`;
    if (font) {
      const text = `${i + 1}  ${it.name.replace(/\.png$/i, '')}`.replace(/[^\w.\- ]/g, '_');
      const fs_ = Math.max(12, Math.round(W / 20));
      const fontBase = path.basename(font).replace(/[':\\]/g, '\\$&');
      f += `,drawtext=fontfile='${fontBase}':text='${text}':x=8:y=8:fontsize=${fs_}:fontcolor=white:box=1:boxcolor=black@0.7:boxborderw=6`;
    }
    return `${f}[v${i}]`;
  });
  let graph;
  if (items.length === 1) graph = `${parts[0].replace(/\[v0\]$/, '[out]')}`;
  else {
    const layout = items.map((_, i) => `${(i % cols) * W}_${Math.floor(i / cols) * H}`).join('|');
    graph = `${parts.join(';')};${items.map((_, i) => `[v${i}]`).join('')}xstack=inputs=${items.length}:layout=${layout}:fill=black[out]`;
  }
  fs.mkdirSync(path.dirname(o.sheet), { recursive: true });
  const args = ['-v', 'error', '-y'];
  for (const it of items) args.push('-i', it.file);
  args.push('-filter_complex', graph, '-map', '[out]', '-frames:v', '1', o.sheet);
  // the font is named relative to its folder, so the filter has no drive colon to escape
  execFileSync('ffmpeg', args, { windowsHide: true, cwd: font ? path.dirname(font) : undefined });
  console.log(`sheet: ${o.sheet} (${items.length} pictures, ${cols}x${rows}, each ${W}x${H})`);
}

async function main() {
  let o;
  try { o = parse(process.argv.slice(2)); } catch (e) { console.error(`still-sheet: ${e.message}\n\n${HELP}`); process.exit(2); }
  if (o.help || !o.dir) { console.log(HELP); return; }
  if (!fs.existsSync(o.dir)) { console.error(`still-sheet: no folder ${o.dir}`); process.exit(2); }
  const items = collect(o.dir);
  if (!items.length) { console.error(`still-sheet: no PNG in ${o.dir}`); process.exit(2); }

  for (const [i, it] of items.entries()) {
    const { w, h } = size(it.file);
    console.log(`${String(i + 1).padStart(2)}  ${it.name.padEnd(30)} ${it.t != null ? `${it.t.toFixed(1).padStart(5)} s` : '       '}  ${w}x${h}`);
  }

  let bad = 0;
  const times = items.filter((it) => it.t != null && it.name !== 'thumb.png').map((it) => it.t);
  const dup = times.filter((t, i) => times.indexOf(t) !== i);
  for (const t of new Set(dup)) { bad++; console.log(`SAME TIME ${t.toFixed(1)} s (two pictures)`); }
  let want;
  try { want = await expectedTimes(o); } catch (e) { console.error(`still-sheet: ${e.message}`); process.exit(2); }
  if (want) {
    const near = (a, b) => Math.abs(a - b) < 0.05;
    for (const t of want) if (!times.some((x) => near(x, t))) { bad++; console.log(`MISSING  t${t.toFixed(1)} (expected, no picture)`); }
    for (const t of times) if (!want.some((x) => near(x, t))) { bad++; console.log(`EXTRA    t${t.toFixed(1)} (picture, not expected)`); }
    if (!bad) console.log(`times: all ${want.length} expected times are there`);
  }

  if (o.sheet) sheet(items, o);
  if (bad) process.exitCode = 1;
}

await main();
