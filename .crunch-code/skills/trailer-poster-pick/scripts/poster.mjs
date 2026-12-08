#!/usr/bin/env node
// Picks the trailer's poster still: frames from the camera video, a numbered sheet, WebP sizes at a few qualities,
// and (only with "install") the site's trailer-poster.webp. Needs ffmpeg and ffprobe on PATH (ffmpeg with libwebp).
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const HELP = `usage:
  node <skill>/scripts/poster.mjs frames  --video <camera.mp4 | work-<lang> folder> --times 0.3,12.3,27.56 --out <folder>
      one PNG per second (c<s>.png) and sheet.png: every frame small, numbered 1, 2, 3 ... in --times order
  node <skill>/scripts/poster.mjs webp    --png <chosen.png> --out <folder> [--q 68,75,82] [--size 1280x720]
      poster-q<N>.webp for each quality, scaled with lanczos; prints a table of sizes in KB
  node <skill>/scripts/poster.mjs install --png <chosen.png> --q <N> [--dest site/assets/img/trailer-poster.webp] [--size 1280x720] [--dry-run]
      writes the WebP to --dest (relative to the current folder), then reads its width and height back with ffprobe

--out must be outside the current git repository (the video and the PNGs never go into it).
`;

function args(argv) {
  const o = { cmd: argv[0], q: '68,75,82', size: '1280x720', dest: 'site/assets/img/trailer-poster.webp', destGiven: false, dryRun: false };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    const take = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith('--')) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === '--video') o.video = take();
    else if (a === '--times') o.times = take();
    else if (a === '--out') o.out = take();
    else if (a === '--png') o.png = take();
    else if (a === '--q') o.q = take();
    else if (a === '--size') o.size = take();
    else if (a === '--dest') { o.dest = take(); o.destGiven = true; }
    else if (a === '--dry-run') o.dryRun = true;
    else if (a === '--help' || a === '-h') o.cmd = 'help';
    else throw new Error(`unknown argument ${a}`);
  }
  return o;
}

function ff(a) {
  try {
    execFileSync('ffmpeg', ['-v', 'error', '-y', ...a], { stdio: ['ignore', 'ignore', 'pipe'], encoding: 'utf8' });
  } catch (e) {
    const detail = String(e.stderr || e.message || '').trim().split(/\r?\n/).slice(0, 3).join(' | ');
    throw new Error(`ffmpeg failed: ${detail || 'unknown error'}`);
  }
}
const kb = (f) => (fs.statSync(f).size / 1024).toFixed(1);
function repoRoot() {
  try { return execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; }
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
function outsideRepo(dir) {
  const root = repoRoot();
  if (!root) return;
  const norm = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
  const rel = path.relative(norm(realOrParent(root)), norm(realOrParent(dir)));
  if (rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel))) {
    throw new Error(`--out ${dir} is inside the repository; use the scratch folder`);
  }
}
function size(s) {
  const m = /^(\d+)x(\d+)$/.exec(s);
  if (!m) throw new Error(`--size must look like 1280x720, not ${s}`);
  return [Number(m[1]), Number(m[2])];
}
function needFile(f, flag) { if (!f || !fs.existsSync(f)) throw new Error(`${flag} ${f || ''} not found`); }

// a work-<lang> folder holds camera-<hash>.mp4; take the newest
function cameraFile(v) {
  if (v && fs.existsSync(v) && fs.statSync(v).isDirectory()) {
    const c = fs.readdirSync(v).filter((n) => /^camera-.*\.mp4$/.test(n)).map((n) => path.join(v, n));
    if (!c.length) throw new Error(`no camera-*.mp4 in ${v}`);
    return c.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
  }
  needFile(v, '--video');
  return v;
}

function frames(o) {
  if (!o.times) throw new Error('--times is needed');
  if (!o.out) throw new Error('--out is needed');
  outsideRepo(o.out);
  const video = cameraFile(o.video);
  const times = o.times.split(',').map((s) => s.trim()).filter(Boolean).map(Number);
  if (!times.length || times.some((t) => !(t >= 0))) throw new Error(`--times must be seconds, not ${o.times}`);
  fs.mkdirSync(o.out, { recursive: true });
  console.log(`video: ${video}`);
  const files = [];
  times.forEach((t, i) => {
    const f = path.join(o.out, `c${t.toFixed(2)}.png`);
    ff(['-ss', t.toFixed(3), '-i', video, '-frames:v', '1', f]);
    if (!fs.existsSync(f)) throw new Error(`no frame at ${t} s (past the end of the video?)`);
    files.push(f);
    console.log(`  ${String(i + 1).padStart(2)}  ${t.toFixed(2).padStart(6)} s  ${path.basename(f)}`);
  });
  // the sheet: each frame at 480x270 with its number, 3 a row
  const cols = Math.min(3, files.length);
  const rows = Math.ceil(files.length / cols);
  const sheet = path.join(o.out, 'sheet.png');
  const inputs = files.flatMap((f) => ['-i', f]);
  const cells = cols * rows;
  const empty = cells - files.length; // black cells after the last frame
  const graph = (label) => {
    const parts = files.map((_, i) => `[${i}:v]scale=480:270,setsar=1${label ? `,drawtext=text='${i + 1}':x=10:y=8:fontsize=40:fontcolor=white:box=1:boxcolor=black@0.7:boxborderw=6` : ''}[c${i}]`);
    for (let k = 0; k < empty; k++) parts.push(`color=black:s=480x270:d=1[e${k}]`);
    const ins = files.map((_, i) => `[c${i}]`).join('') + Array.from({ length: empty }, (_, k) => `[e${k}]`).join('');
    const layout = Array.from({ length: cells }, (_, i) => `${(i % cols) * 480}_${Math.floor(i / cols) * 270}`).join('|');
    return cells === 1 ? `${parts[0].replace('[c0]', '[v]')}` : `${parts.join(';')};${ins}xstack=inputs=${cells}:layout=${layout}[v]`;
  };
  let labelled = true;
  try { ff([...inputs, '-filter_complex', graph(true), '-map', '[v]', '-frames:v', '1', sheet]); } catch {
    labelled = false; // drawtext without a font: the sheet without numbers, read the order from the list above
    ff([...inputs, '-filter_complex', graph(false), '-map', '[v]', '-frames:v', '1', sheet]);
  }
  console.log(`sheet: ${sheet} (${cols} a row, left to right${labelled ? ', numbered' : ', no numbers: count left to right'})`);
}

function webp(o, out, q, [w, h]) {
  ff(['-i', o.png, '-vf', `scale=${w}:${h}:flags=lanczos`, '-c:v', 'libwebp', '-quality', String(q), '-compression_level', '6', '-preset', 'picture', out]);
}

function compare(o) {
  needFile(o.png, '--png');
  if (!o.out) throw new Error('--out is needed');
  outsideRepo(o.out);
  fs.mkdirSync(o.out, { recursive: true });
  const wh = size(o.size);
  const qs = o.q.split(',').map((s) => s.trim()).filter(Boolean).map(Number);
  if (!qs.length || qs.some((q) => !Number.isFinite(q) || q < 0 || q > 100)) throw new Error(`--q wants comma-separated numbers between 0 and 100, not "${o.q}"`);
  console.log(`png: ${o.png} (${kb(o.png)} KB)`);
  console.log('  quality      KB  file');
  for (const q of qs) {
    const f = path.join(o.out, `poster-q${q}.webp`);
    webp(o, f, q, wh);
    console.log(`  q${String(q).padEnd(6)} ${kb(f).padStart(7)}  ${f}`);
  }
}

function install(o) {
  needFile(o.png, '--png');
  const q = Number(o.q);
  if (!Number.isFinite(q) || q < 0 || q > 100 || o.q.includes(',')) throw new Error('install needs one --q between 0 and 100');
  const wh = size(o.size);
  if (!o.destGiven && !fs.existsSync(path.join(process.cwd(), 'site', 'assets', 'img'))) {
    throw new Error('run install from the repository root (site/assets/img not found), or pass --dest <path>');
  }
  const dest = path.resolve(o.dest);
  const before = fs.existsSync(dest) ? `${kb(dest)} KB` : 'none';
  if (o.dryRun) { console.log(`dry run: would write ${dest} at q${q}, ${wh.join('x')} (now: ${before})`); return; }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  webp(o, dest, q, wh);
  const got = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', dest], { encoding: 'utf8' }).trim();
  const ok = got === `${wh[0]},${wh[1]}`;
  console.log(`wrote ${dest}: ${before} -> ${kb(dest)} KB, ${got.replace(',', 'x')} ${ok ? 'OK' : `WRONG (wanted ${wh.join('x')})`}`);
  if (!ok) process.exitCode = 1;
}

try {
  const o = args(process.argv.slice(2));
  if (o.cmd === 'frames') frames(o);
  else if (o.cmd === 'webp') compare(o);
  else if (o.cmd === 'install') install(o);
  else { process.stdout.write(HELP); if (o.cmd && o.cmd !== 'help' && o.cmd !== '--help' && o.cmd !== '-h') process.exitCode = 2; }
} catch (e) {
  console.error(`poster: ${e.message}`);
  process.exit(2);
}
