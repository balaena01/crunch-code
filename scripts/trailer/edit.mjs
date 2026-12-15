// The release trailer, cut to the music: the footage record.mjs made (one file per scene), shown by a moving camera
// (camera.mjs: boards tilted in 3D, zoomed into the ARENA, kicked on the beats), the words of content.mjs on the beats
// of timeline.mjs, and the music track (a file outside the repository: it is never part of it).
//
//   node scripts/trailer/edit.mjs --music <file> --src <record.mjs --out folder> --out <folder outside the repo>
//        [--lang ja|en] [--music-start 97.671] [--version v3] [--fps 60] [--only trailer,loop,stills]
//        [--frames 1.2,23.2]
//
//   --music        the track (mp3, wav …). Read only
//   --music-start  the second of the track that t = 0 is (default timeline.mjs MUSIC_START: 1:37.671, 2 beats before
//                  the logo's hit). The cut is counted in the track's beats from there
//   --src          the folder record.mjs wrote into (the scenes are <src>/<lang>/<scene>.mp4, with <scene>.json: its
//                  marks, the boxes of the screen and its size). Record them with --scale 2 (3840×2160): the camera
//                  zooms in up to 2.6 times
//   --out          where the results go (refused inside the repository):
//                  trailer-<lang>-<version>.mp4   1920×1080, 60 fps, H.264 about 15 Mbps + AAC 192 kbps
//                  loop-<lang>-<version>.mp4/.webm  the site's loop: 8 bars of the picture, no words, no sound,
//                                                 1280×720 30 fps, its end blended into its start; poster.png
//                  stills-<lang>-<version>/       one frame per cut (t<second>.png) and thumb.png (the first frame)
//   --only         some of trailer, loop, stills (default all three)
//   --frames       only these seconds, as PNGs in <out>/frames-<lang>/: c<s>.png the camera, w<s>.png the words,
//                  p<s>.png both (to look at a moment without making the whole trailer)
//
// Three passes: the camera's picture (a page in a headless Chrome / Edge draws each frame; work-<lang>/camera-<hash>.mp4),
// the words on a transparent layer (titles.mjs; work-<lang>/titles-<hash>.mov), then ffmpeg lays the words and the
// music over the picture. The first two are kept and used again while nothing they come from changed. Needs ffmpeg on
// PATH. Nothing here calls a model or touches port 3939.
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from '../lib/cdp.mjs';
import { keeper } from '../lib/testserver.mjs';
import { TITLE_WORDS as DEFAULT_TITLE_WORDS } from './content.mjs';
import { titlesHtml } from './titles.mjs';
import { makePlan, frameAt, stageHtml, shotTimes } from './camera.mjs';
import * as DEFAULT_TL from './timeline.mjs';
// the browsers and ffmpeg processes this script starts are stopped by their process ids if it ends early
const keep = keeper();

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const HERE = path.join(ROOT, 'scripts', 'trailer');
const WEB = path.join(ROOT, 'web');

export function parseArgs(argv) {
  const o = { music: '', audioCopy: '', musicStart: DEFAULT_TL.MUSIC_START, src: '', out: '', lang: 'ja', preset: 'v3', version: 'v3', fps: 60, only: ['trailer', 'loop', 'stills'], frames: null };
  const take = (i, n) => {
    if (argv[i + 1] == null || /^--/.test(argv[i + 1])) throw new Error(`${n} needs a value`);
    return argv[i + 1];
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--music') o.music = path.resolve(take(i++, a));
    else if (a === '--audio-copy') o.audioCopy = path.resolve(take(i++, a));
    else if (a === '--music-start') o.musicStart = Number(take(i++, a));
    else if (a === '--src') o.src = path.resolve(take(i++, a));
    else if (a === '--out') o.out = path.resolve(take(i++, a));
    else if (a === '--lang') o.lang = take(i++, a);
    else if (a === '--preset') o.preset = take(i++, a);
    else if (a === '--version') o.version = take(i++, a);
    else if (a === '--fps') o.fps = Number(take(i++, a));
    else if (a === '--only') o.only = take(i++, a).split(',').map((x) => x.trim());
    else if (a === '--frames') o.frames = take(i++, a).split(',').map(Number).filter((x) => x >= 0 && x < DEFAULT_TL.LENGTH);
    else throw new Error(`unknown option ${a}`);
  }
  if (!['ja', 'en'].includes(o.lang)) throw new Error('--lang is ja or en');
  if (!['v3', 'v4'].includes(o.preset)) throw new Error('--preset is v3 or v4');
  if (!o.src || !o.out) throw new Error('--src and --out are needed');
  const inRepo = (p) => !path.relative(ROOT, p).startsWith('..') && !path.isAbsolute(path.relative(ROOT, p));
  if (inRepo(o.out)) throw new Error('--out must be outside the repository (videos and music are never part of it)');
  if (!o.frames && o.only.includes('trailer') && !o.music && !o.audioCopy) throw new Error('--music or --audio-copy is needed for the trailer');
  if (o.music && !fs.existsSync(o.music)) throw new Error(`no music file: ${o.music}`);
  if (o.audioCopy && !fs.existsSync(o.audioCopy)) throw new Error(`no audio-copy file: ${o.audioCopy}`);
  return o;
}

const ff = (args) => {
  const r = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', ...args], { encoding: 'utf8', windowsHide: true, maxBuffer: 1 << 26 });
  if (r.status !== 0) throw new Error(`ffmpeg: ${(r.stderr || '').slice(0, 800)}`);
};

// a scene's file, its marks and boxes (<scene>.json, record.mjs) and its video's size and frame count (ffprobe)
function readScene(dir, name) {
  const file = path.join(dir, `${name}.mp4`);
  if (!fs.existsSync(file)) throw new Error(`no footage ${file} (record.mjs --scene ${name})`);
  const jf = path.join(dir, `${name}.json`);
  const j = fs.existsSync(jf) ? JSON.parse(fs.readFileSync(jf, 'utf8')) : {};
  const p = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-count_packets', '-show_entries', 'stream=width,height,nb_read_packets', '-of', 'json', file], { encoding: 'utf8', windowsHide: true });
  const s = JSON.parse(p.stdout || '{}').streams?.[0];
  if (!s) throw new Error(`ffprobe could not read ${file}`);
  const css = j.size ? { width: j.size.width, height: j.size.height } : s.width < s.height ? { width: 390, height: 844 } : { width: 1920, height: 1080 };
  const st = fs.statSync(file);
  return { name, file, marks: j.marks || {}, rects: j.rects || {}, css, video: { width: s.width, height: s.height }, fps: j.fps || 60, frames: Number(s.nb_read_packets) || 1, stamp: `${st.size}:${st.mtimeMs}` };
}

// ── the footage, frame by frame: one ffmpeg per board, reading forward, each frame a JPEG ──
class Decoder {
  constructor(file, k0, fps, width) {
    this.k = k0 - 1;
    this.last = null;
    this.frames = [];
    this.waiters = [];
    this.chunks = [];
    this.prev = -1;
    this.ended = false;
    const ss = k0 > 0 ? ((k0 - 0.5) / fps).toFixed(5) : '0';
    this.proc = spawn('ffmpeg', ['-loglevel', 'error', '-ss', ss, '-i', file, '-an', '-vf', `scale=${width}:-2:flags=lanczos`, '-f', 'image2pipe', '-c:v', 'mjpeg', '-q:v', '2', 'pipe:1'], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    keep.track(this.proc.pid, 'ffmpeg');
    this.proc.stdout.on('data', (d) => this.push(d));
    this.proc.stdout.on('end', () => {
      this.ended = true;
      this.wake();
    });
    this.proc.on('exit', () => keep.untrack?.(this.proc.pid));
  }
  // a JPEG ends with FF D9 (ffmpeg's MJPEG has no other FF D9 in it)
  push(d) {
    let from = 0;
    for (let i = 0; i < d.length; i++) {
      if (this.prev === 0xff && d[i] === 0xd9) {
        this.chunks.push(d.subarray(from, i + 1));
        this.frames.push(Buffer.concat(this.chunks));
        this.chunks = [];
        from = i + 1;
      }
      this.prev = d[i];
    }
    if (from < d.length) this.chunks.push(d.subarray(from));
    if (this.frames.length > 6) this.proc.stdout.pause();
    this.wake();
  }
  wake() {
    const w = this.waiters;
    this.waiters = [];
    for (const r of w) r();
  }
  async next() {
    while (!this.frames.length) {
      if (this.ended) return null;
      await new Promise((r) => this.waiters.push(r));
    }
    const fr = this.frames.shift();
    if (this.frames.length < 3) this.proc.stdout.resume();
    return fr;
  }
  async frameAt(k) {
    while (this.k < k) {
      const fr = await this.next();
      if (!fr) break; // past the end: the last frame stays
      this.last = fr;
      this.k++;
    }
    return this.last;
  }
  close() {
    try {
      this.proc.kill();
    } catch {
      /* gone */
    }
  }
}

// the page's files: the stage, the frames (/f/<board>/<frame>), the fonts and the logo for the words
function server({ pages, boards, fps }) {
  const decoders = new Map();
  const types = { '.css': 'text/css', '.woff2': 'font/woff2', '.png': 'image/png' };
  const srv = http.createServer(async (req, res) => {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    try {
      if (pages[p]) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(pages[p]);
      }
      const m = /^\/f\/([\w-]+)\/(\d+)$/.exec(p);
      if (m) {
        const b = boards.get(m[1]);
        const k = Number(m[2]);
        let d = decoders.get(m[1]);
        if (!d || k < d.k || k > d.k + 240) {
          if (d) d.close();
          d = new Decoder(b.file, k, fps, b.decodeW);
          decoders.set(m[1], d);
        }
        const jpg = await d.frameAt(k);
        if (!jpg) throw new Error(`no frame ${k} of ${b.file}`);
        res.writeHead(200, { 'Content-Type': 'image/jpeg' });
        return res.end(jpg);
      }
      const abs = path.resolve(WEB, `.${p}`);
      if (!abs.startsWith(WEB + path.sep) || !/^\/(fonts|assets)\//.test(p) || !fs.existsSync(abs)) {
        res.writeHead(404);
        return res.end();
      }
      res.writeHead(200, { 'Content-Type': types[path.extname(abs)] || 'application/octet-stream' });
      fs.createReadStream(abs).pipe(res);
    } catch (e) {
      res.writeHead(500);
      res.end(String(e.message || e));
    }
  });
  // a board's decoder ends with its shot
  srv.closeBoards = (keepIds) => {
    for (const [id, d] of decoders) {
      if (keepIds.has(id)) continue;
      d.close();
      decoders.delete(id);
    }
  };
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve(srv)));
}

function encoder(file, fps, args) {
  const enc = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(fps), '-i', '-', ...args, file], { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true });
  keep.track(enc.pid, 'ffmpeg');
  let err = '';
  enc.stderr.on('data', (d) => (err += d));
  const done = new Promise((resolve, reject) => enc.on('exit', (c) => (c === 0 ? resolve() : reject(new Error(`ffmpeg ${path.basename(file)}: ${err.slice(0, 400)}`)))));
  return {
    write: async (buf) => {
      if (!enc.stdin.write(buf)) await once(enc.stdin, 'drain');
    },
    end: async () => {
      enc.stdin.end();
      await done;
    },
  };
}

async function openPage(o, url, transparent) {
  const browser = await launchBrowser({ profiles: path.join(o.out, '.browser-profiles') });
  if (!browser) throw new Error('no Chrome or Edge found');
  keep.track(browser.pid, 'browser');
  const page = await browser.page({ width: 1920, height: 1080 });
  if (transparent) await page.send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });
  await page.go(url);
  for (let i = 0; i < 100; i++) {
    if (await page.eval('typeof window.render === "function"').catch(() => false)) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  return {
    page,
    close: async () => {
      page.close();
      await browser.close();
      keep.stop(browser.pid);
    },
  };
}

// the frames to draw: the plan, and each board's decode width (wide enough that the camera's closest look at it is
// drawn from at least as many pixels as it shows)
function prepare(o, dir, tl) {
  // (--frames: only the shots those seconds are in)
  const wanted = (i) => !o.frames || o.frames.some((t) => t >= shotTimes(i, tl)[0] - 1e-9 && t < shotTimes(i, tl)[1] - 1e-9);
  const names = [...new Set(tl.SHOTS.flatMap((s, i) => (wanted(i) ? s.boards.map((b) => b.src) : [])))];
  const scenes = {};
  for (const n of names) scenes[n] = readScene(dir, n);
  const plan = makePlan(scenes, o.fps, wanted, tl);
  const boards = new Map();
  for (const s of plan) for (const b of s.boards) boards.set(b.id, { file: b.sc.file, sc: b.sc, need: 0 });
  const total = Math.round(tl.LENGTH * o.fps);
  for (let f = 0; f < total; f++) {
    for (const b of frameAt(plan, f, o.fps, tl).boards) {
      const B = boards.get(b.id);
      B.need = Math.max(B.need, (1.1 * b.w * B.sc.css.width) / b.crop[2]);
    }
  }
  for (const B of boards.values()) B.decodeW = Math.min(B.sc.video.width, 2 * Math.ceil(Math.max(B.need, 640) / 2));
  return { scenes, plan, boards, total, tl };
}

// one frame's draw list with the frames' addresses and the cut in the decoded pixels
function drawList(plan, boards, f, fps, tl) {
  const L = frameAt(plan, f, fps, tl);
  for (const b of L.boards) {
    const B = boards.get(b.id);
    const k = B.decodeW / B.sc.css.width;
    b.url = `/f/${b.id}/${b.k}`;
    b.cropPx = b.crop.map((x) => x * k);
  }
  return L;
}

async function renderCamera(o, prep, file, only = null) {
  const srv = await server({ pages: { '/stage.html': stageHtml() }, boards: prep.boards, fps: o.fps });
  const P = await openPage(o, `http://127.0.0.1:${srv.address().port}/stage.html`, false);
  const enc = only ? null : encoder(file, o.fps, ['-c:v', 'libx264', '-preset', 'fast', '-crf', '12', '-pix_fmt', 'yuv420p']);
  try {
    const list = only ? only.map((t) => Math.round(t * o.fps)) : Array.from({ length: prep.total }, (_, f) => f);
    const t0 = Date.now();
    for (const [i, f] of list.entries()) {
      const L = drawList(prep.plan, prep.boards, f, o.fps, prep.tl);
      srv.closeBoards(new Set(L.boards.map((b) => b.id)));
      const ok = await P.page.eval(`window.render(${JSON.stringify(L)})`);
      if (ok !== true) throw new Error(`frame ${f}: the stage did not draw (${JSON.stringify(ok).slice(0, 200)})`);
      if (only) {
        const png = await P.page.send('Page.captureScreenshot', { format: 'png' });
        fs.writeFileSync(path.join(file, `c${(f / o.fps).toFixed(2).padStart(5, '0')}.png`), Buffer.from(png.result.data, 'base64'));
        continue;
      }
      const shot = await P.page.send('Page.captureScreenshot', { format: 'jpeg', quality: 93, optimizeForSpeed: true });
      if (shot.error) throw new Error(shot.error.message);
      await enc.write(Buffer.from(shot.result.data, 'base64'));
      if (i % (o.fps * 5) === 0 && i) console.log(`  camera: ${(i / o.fps).toFixed(0)} s of ${prep.tl.LENGTH} (${Math.round((Date.now() - t0) / i)} ms a frame)`);
    }
    if (enc) await enc.end();
  } finally {
    srv.closeBoards(new Set());
    await P.close();
    srv.close();
  }
}

// the words layer: every frame into a video with alpha, or (only: seconds) one PNG each into the folder `file`
async function renderTitles(o, file, tl, titleWords, only = null) {
  const fontCss = `/fonts/${fs.readdirSync(path.join(WEB, 'fonts')).find((f) => /^fonts\..*\.css$/.test(f))}`;
  const grid0 = +((((tl.HIT - o.musicStart) % tl.BEAT) + tl.BEAT) % tl.BEAT).toFixed(3);
  const html = titlesHtml({ fontCss, logo: '/assets/branding/logo/crunch-logo.png', words: titleWords[o.lang], titles: tl.TITLES, drops: tl.DROPS, grid0, beat: tl.BEAT, length: tl.LENGTH, endAt: tl.LENGTH + 1 });
  const srv = await server({ pages: { '/titles.html': html }, boards: new Map(), fps: o.fps });
  const P = await openPage(o, `http://127.0.0.1:${srv.address().port}/titles.html`, true);
  const enc = only ? null : encoder(file, o.fps, ['-c:v', 'qtrle', '-pix_fmt', 'argb']);
  try {
    await P.page.eval('window.ready()');
    const list = only ? only.map((t) => Math.round(t * o.fps)) : Array.from({ length: Math.round(tl.LENGTH * o.fps) }, (_, f) => f);
    const t0 = Date.now();
    for (const [i, f] of list.entries()) {
      await P.page.eval(`window.render(${(f / o.fps).toFixed(5)})`);
      const shot = await P.page.send('Page.captureScreenshot', { format: 'png' });
      if (shot.error) throw new Error(shot.error.message);
      if (only) {
        fs.writeFileSync(path.join(file, `w${(f / o.fps).toFixed(2).padStart(5, '0')}.png`), Buffer.from(shot.result.data, 'base64'));
        continue;
      }
      await enc.write(Buffer.from(shot.result.data, 'base64'));
      if (i % (o.fps * 10) === 0 && i) console.log(`  words: ${i / o.fps} s of ${tl.LENGTH} (${Math.round((Date.now() - t0) / i)} ms a frame)`);
    }
    if (enc) await enc.end();
  } finally {
    await P.close();
    srv.close();
  }
}

// a pass's file in work-<lang>/, named by what it comes from: kept while that stays the same
function cached(work, kind, parts) {
  const key = crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 12);
  const ext = kind === 'titles' ? 'mov' : 'mp4';
  return { file: path.join(work, `${kind}-${key}.${ext}`), old: () => fs.readdirSync(work).filter((f) => f.startsWith(`${kind}-`)).map((f) => path.join(work, f)) };
}

async function pass(work, kind, parts, make) {
  const c = cached(work, kind, parts);
  if (fs.existsSync(c.file)) {
    console.log(`the ${kind}: the same as last time`);
    return c.file;
  }
  for (const f of c.old()) fs.rmSync(f, { force: true });
  console.log(`the ${kind} …`);
  const part = c.file.replace(/(\.\w+)$/, '.part$1');
  await make(part);
  fs.renameSync(part, c.file);
  return c.file;
}

function buildTrailer(o, camera, titles, out, tl) {
  if (o.audioCopy) {
    const graph = `[0:v][1:v]overlay=0:0:format=auto,fade=t=out:st=${(tl.LENGTH - tl.FADE).toFixed(2)}:d=${tl.FADE},format=yuv420p[vout]`;
    ff(['-i', camera, '-i', titles, '-i', o.audioCopy, '-filter_complex', graph, '-map', '[vout]', '-map', '2:a:0', '-t', tl.LENGTH.toFixed(3), '-r', String(o.fps), '-c:v', 'libx264', '-preset', 'slow', '-profile:v', 'high', '-b:v', '15M', '-maxrate', '20M', '-bufsize', '30M', '-pix_fmt', 'yuv420p', '-c:a', 'copy', '-movflags', '+faststart', out]);
    return;
  }
  const graph = [
    `[0:v][1:v]overlay=0:0:format=auto,fade=t=out:st=${(tl.LENGTH - tl.FADE).toFixed(2)}:d=${tl.FADE},format=yuv420p[vout]`,
    `[2:a]asetpts=PTS-STARTPTS,afade=t=out:st=${(tl.LENGTH - tl.MUSIC_FADE).toFixed(2)}:d=${tl.MUSIC_FADE},aformat=sample_rates=48000:channel_layouts=stereo[aout]`,
  ].join(';');
  ff(['-i', camera, '-i', titles, '-ss', o.musicStart.toFixed(3), '-t', tl.LENGTH.toFixed(3), '-i', o.music, '-filter_complex', graph, '-map', '[vout]', '-map', '[aout]', '-t', tl.LENGTH.toFixed(3), '-r', String(o.fps), '-c:v', 'libx264', '-preset', 'slow', '-profile:v', 'high', '-b:v', '15M', '-maxrate', '20M', '-bufsize', '30M', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', out]);
}

// the site's loop: LOOP.len seconds of the camera's picture whose last LOOP.xfade seconds blend into its first, so it
// repeats without a seam; and one still for the site's frame before the video plays
// (beat 25.5: SKILL CAST, PERFECT! and its rays on the ARENA)
export const POSTER_AT = DEFAULT_TL.at(25.5);
function buildLoop(camera, base, tl) {
  const L = tl.LOOP.len;
  const X = tl.LOOP.xfade;
  const graph = `[0:v]setpts=PTS-STARTPTS,fps=30,scale=1280:720:flags=lanczos,setsar=1,split=2[a][b];[a]trim=start=${X}:end=${L + X},setpts=PTS-STARTPTS[body];[b]trim=start=0:end=${X},setpts=PTS-STARTPTS[head];[body][head]xfade=transition=fade:duration=${X}:offset=${(L - X).toFixed(3)},format=yuv420p[v]`;
  const input = ['-ss', tl.LOOP.from.toFixed(3), '-t', (L + X + 0.2).toFixed(3), '-i', camera];
  ff([...input, '-filter_complex', graph, '-map', '[v]', '-an', '-t', L.toFixed(3), '-c:v', 'libx264', '-preset', 'slow', '-crf', '26', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', `${base}.mp4`]);
  ff([...input, '-filter_complex', graph, '-map', '[v]', '-an', '-t', L.toFixed(3), '-c:v', 'libvpx-vp9', '-crf', '36', '-b:v', '0', '-row-mt', '1', '-deadline', 'good', '-cpu-used', '2', `${base}.webm`]);
  ff(['-ss', tl.at(25.5).toFixed(3), '-i', camera, '-frames:v', '1', '-vf', 'scale=1280:720:flags=lanczos', `${base}-poster.png`]);
}

// one frame per cut (a little into it), named by its second, and the first frame (the thumbnail)
function buildStills(trailer, dir, plan) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  ff(['-i', trailer, '-frames:v', '1', path.join(dir, 'thumb.png')]);
  for (const s of plan) {
    const t = Math.min(s.t1 - 0.05, s.t0 + Math.min(0.5, (s.t1 - s.t0) * 0.45));
    ff(['-ss', t.toFixed(3), '-i', trailer, '-frames:v', '1', path.join(dir, `t${t.toFixed(2).padStart(5, '0')}.png`)]);
  }
}

async function main() {
  let o;
  try {
    o = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`edit: ${e.message} (see the top of scripts/trailer/edit.mjs)`);
    process.exit(2);
  }
  if (spawnSync('ffmpeg', ['-version'], { windowsHide: true }).status !== 0) {
    console.error('edit: ffmpeg is not on PATH (this script does not install it)');
    process.exit(4);
  }
  const tl = o.preset === 'v4' ? await import('./timeline-v4.mjs') : DEFAULT_TL;
  const titleWords = o.preset === 'v4' ? (await import('./content-v4.mjs')).TITLE_WORDS : DEFAULT_TITLE_WORDS;
  const tlFile = o.preset === 'v4' ? 'timeline-v4.mjs' : 'timeline.mjs';
  const dir = path.join(o.src, o.lang);
  let prep;
  try {
    prep = prepare(o, dir, tl);
  } catch (e) {
    console.error(`edit: ${e.message}`);
    process.exit(3);
  }
  fs.mkdirSync(o.out, { recursive: true });
  console.log('the cut:');
  for (const s of prep.plan) if (s.boards.length) console.log(`  ${s.t0.toFixed(2).padStart(6)}–${s.t1.toFixed(2).padStart(6)} s  beat ${String(s.beat).padStart(4)}  ${s.boards.map((b) => `${b.src} ${b.times[0].toFixed(2)}→${b.times[b.times.length - 1].toFixed(2)}`).join(' | ')}`);
  if (o.frames) {
    const fdir = path.join(o.out, `frames-${o.lang}`);
    fs.mkdirSync(fdir, { recursive: true });
    await renderCamera(o, prep, fdir, o.frames);
    await renderTitles(o, fdir, tl, titleWords, o.frames);
    // the picture as it will be: the words over the camera
    for (const t of o.frames) {
      const n = (Math.round(t * o.fps) / o.fps).toFixed(2).padStart(5, '0');
      ff(['-i', path.join(fdir, `c${n}.png`), '-i', path.join(fdir, `w${n}.png`), '-filter_complex', 'overlay=0:0', path.join(fdir, `p${n}.png`)]);
    }
    console.log(`  → ${fdir} (c: the camera, w: the words, p: both)`);
    return;
  }
  const work = path.join(o.out, `work-${o.lang}`);
  fs.mkdirSync(work, { recursive: true });
  const src = (f) => fs.readFileSync(path.join(HERE, f), 'utf8');
  const camParts = [o.preset, o.fps, src('camera.mjs'), src(tlFile), Object.values(prep.scenes).map((s) => [s.name, s.stamp, s.marks, s.rects])];
  const camera = await pass(work, 'camera', camParts, (f) => renderCamera(o, prep, f));
  const name = `${o.lang}-${o.version}`;
  const trailer = path.join(o.out, `trailer-${name}.mp4`);
  if (o.only.includes('trailer')) {
    const titles = await pass(work, 'titles', [o.preset, titleWords[o.lang], tl.TITLES, tl.DROPS, o.musicStart, tl.LENGTH, o.fps, src('titles.mjs')], (f) => renderTitles(o, f, tl, titleWords));
    console.log('the trailer …');
    buildTrailer(o, camera, titles, trailer, tl);
    console.log(`  → ${trailer} (${(fs.statSync(trailer).size / 1e6).toFixed(1)} MB)`);
  }
  if (o.only.includes('loop')) {
    const base = path.join(o.out, `loop-${name}`);
    buildLoop(camera, base, tl);
    console.log(`  → ${base}.mp4 (${(fs.statSync(`${base}.mp4`).size / 1e6).toFixed(1)} MB), .webm (${(fs.statSync(`${base}.webm`).size / 1e6).toFixed(1)} MB), -poster.png`);
  }
  if (o.only.includes('stills') && fs.existsSync(trailer)) {
    const sd = path.join(o.out, `stills-${name}`);
    buildStills(trailer, sd, prep.plan);
    console.log(`  → ${sd}`);
  }
}

main().catch((e) => {
  console.error(`edit: ${e.stack || e.message}`);
  process.exit(1);
});
