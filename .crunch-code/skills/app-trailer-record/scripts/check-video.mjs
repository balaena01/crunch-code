// Checks the videos that scripts/trailer/record.mjs made: size, fps, frame count, still (frozen) stretches, and a
// contact sheet (a few frames side by side in one PNG) to look at. Also sums up <out>/<lang>-results.json.
// Runs ffprobe / ffmpeg with execFile (no shell). Changes nothing but the sheet file it is told to write.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

const HELP = `usage:
  node check-video.mjs <video.mp4> [more videos] [--sheet <file.png>] [--range 40-47] [--crop w:h:x:y]
                       [--cols 4] [--width 450] [--freeze 0.5]
  node check-video.mjs --results <out folder> [--lang ja]

  <video>     prints width, height, fps, frames, seconds, codec, and the still stretches (freezedetect)
  --sheet     also writes a contact sheet PNG (only with one video). Frames: --range a-b (frame numbers),
              or 12 frames spread over the whole video
  --crop      crop each frame before the sheet (ffmpeg crop=w:h:x:y), to look at one part of the screen
  --cols      sheet columns (default 4); --width: each frame's width in the sheet (default 450)
  --freeze    shortest still stretch to report, in seconds (default 0.5; 0 turns the check off)
  --results   reads <out>/<lang>-results.json: each scene's files, page errors and failures
`;

function parse(argv) {
  const o = { videos: [], sheet: '', range: '', crop: '', cols: 4, width: 450, freeze: 0.5, results: '', lang: 'ja' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const v = () => {
      if (argv[i + 1] == null) throw new Error(`${a} needs a value`);
      return argv[++i];
    };
    if (a === '--help' || a === '-h') o.help = true;
    else if (a === '--sheet') o.sheet = path.resolve(v());
    else if (a === '--range') o.range = v();
    else if (a === '--crop') o.crop = v();
    else if (a === '--cols') o.cols = Number(v());
    else if (a === '--width') o.width = Number(v());
    else if (a === '--freeze') o.freeze = Number(v());
    else if (a === '--results') o.results = path.resolve(v());
    else if (a === '--lang') o.lang = v();
    else if (a.startsWith('--')) throw new Error(`unknown option ${a}`);
    else o.videos.push(path.resolve(a));
  }
  if (o.range) {
    if (!/^\d+-\d+$/.test(o.range)) throw new Error('--range is a-b (frame numbers)');
    const [a, b] = o.range.split('-').map(Number);
    if (b < a) throw new Error('--range must have a <= b');
  }
  if (o.crop && !/^\d+:\d+:\d+:\d+$/.test(o.crop)) throw new Error('--crop is w:h:x:y');
  if (!Number.isInteger(o.cols) || o.cols < 1) throw new Error('--cols must be an integer >= 1');
  if (!Number.isInteger(o.width) || o.width < 16) throw new Error('--width must be an integer >= 16');
  if (!Number.isFinite(o.freeze) || o.freeze < 0) throw new Error('--freeze must be a number >= 0');
  return o;
}

function probe(file) {
  const out = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-count_frames',
    '-show_entries', 'stream=codec_name,width,height,r_frame_rate,nb_read_frames:format=duration', '-of', 'json', file], { encoding: 'utf8' });
  const j = JSON.parse(out || '{}');
  const s = (j.streams && j.streams[0]) || {};
  const fmt = j.format || {};
  if (!s.width || !s.height) throw new Error(`ffprobe found no video stream in ${file}`);
  const [n, d] = String(s.r_frame_rate || '0/1').split('/').map(Number);
  return { codec: s.codec_name, width: s.width, height: s.height, fps: d ? n / d : 0, frames: Number(s.nb_read_frames) || 0, seconds: Number(fmt.duration) || 0 };
}

function stills(file, minSec) {
  const r = spawnSync('ffmpeg', ['-v', 'info', '-hide_banner', '-nostats', '-i', file, '-vf', `freezedetect=n=-60dB:d=${minSec}`, '-an', '-f', 'null', '-'], { encoding: 'utf8', windowsHide: true });
  if (r.error) throw new Error(`ffmpeg failed to start: ${r.error.code || r.error.message}`);
  if (r.status !== 0) {
    const tail = String(r.stderr || '').trim().split(/\r?\n/).slice(-3).join(' | ');
    throw new Error(`ffmpeg freezedetect exited ${r.status}${tail ? `: ${tail}` : ''}`);
  }
  const found = [];
  let start = null;
  for (const line of String(r.stderr).split(/\r?\n/)) {
    const a = line.match(/freeze_start: ([\d.]+)/);
    const b = line.match(/freeze_end: ([\d.]+)/);
    if (a) start = Number(a[1]);
    if (b && start != null) { found.push([start, Number(b[1])]); start = null; }
  }
  if (start != null) found.push([start, null]); // still until the end
  return found;
}

function sheet(file, info, o) {
  let select;
  let count;
  if (o.range) {
    const [a, b] = o.range.split('-').map(Number);
    select = `select=between(n\\,${a}\\,${b})`;
    count = b - a + 1;
  } else {
    count = 12;
    const step = Math.max(1, Math.floor(info.frames / count));
    select = `select=not(mod(n\\,${step}))`;
  }
  const rows = Math.max(1, Math.ceil(count / o.cols));
  const vf = [select, o.crop ? `crop=${o.crop}` : '', `scale=${o.width}:-1`, `tile=${o.cols}x${rows}`].filter(Boolean).join(',');
  fs.mkdirSync(path.dirname(o.sheet), { recursive: true });
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', file, '-vf', vf, '-frames:v', '1', o.sheet], { windowsHide: true });
  console.log(`  sheet: ${o.sheet} (${count} frames, ${o.cols}x${rows})`);
}

function results(o) {
  const f = path.join(o.results, `${o.lang}-results.json`);
  if (!fs.existsSync(f)) throw new Error(`no ${f} (record.mjs writes it at the end of a run)`);
  const list = JSON.parse(fs.readFileSync(f, 'utf8'));
  let bad = 0;
  for (const r of list) {
    if (r.error) { bad++; console.log(`FAIL ${r.scene}: ${r.error}`); continue; }
    const errs = (r.errors || []).length;
    if (errs) bad++;
    console.log(`${errs ? 'ERR ' : 'ok  '} ${r.scene}: ${(r.made || []).length} file(s), ${errs} page error(s), ${r.msPerFrame} ms a frame`);
    for (const e of (r.errors || []).slice(0, 3)) console.log(`      ${e}`);
  }
  console.log(`${list.length} scene(s), ${bad} with a failure or page errors`);
  if (bad) process.exitCode = 1;
}

function main() {
  let o;
  try { o = parse(process.argv.slice(2)); } catch (e) { console.error(`check-video: ${e.message}\n\n${HELP}`); process.exit(2); }
  if (o.help || (!o.videos.length && !o.results)) { console.log(HELP); return; }
  if (o.results) { results(o); return; }
  if (o.sheet && o.videos.length !== 1) { console.error('check-video: --sheet takes one video'); process.exit(2); }
  for (const v of o.videos) {
    if (!fs.existsSync(v)) { console.log(`MISSING ${v}`); process.exitCode = 1; continue; }
    try {
      const info = probe(v);
      console.log(`${path.basename(v)}: ${info.width}x${info.height} ${info.fps.toFixed(2)} fps, ${info.frames} frames, ${info.seconds.toFixed(2)} s, ${info.codec}`);
      if (o.freeze > 0) {
        const st = stills(v, o.freeze);
        if (!st.length) console.log(`  still stretches (>= ${o.freeze} s): none`);
        for (const [a, b] of st) console.log(`  still: ${a.toFixed(2)} s → ${b == null ? 'end' : `${b.toFixed(2)} s (${(b - a).toFixed(2)} s)`}`);
      }
      if (o.sheet) sheet(v, info, o);
    } catch (e) {
      console.error(`ERROR ${v}: ${e.message}`);
      process.exitCode = 1;
    }
  }
}

main();
