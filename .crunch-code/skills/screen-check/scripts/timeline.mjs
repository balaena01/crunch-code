// Shoots the same effect over time before (the last commit) and after (the working folder), on the desktop and on
// the phone, then puts the frames into one sheet per size (row 1 before, row 2 after) and counts which frame numbers
// differ. Each side and size gets its own fresh test server (fake AIs, a temp data folder; the repository's
// scripts/lib/testserver.mjs) and the same scenario, so frame k is the same moment on both sides. On the phone the
// pager is turned to a page first (default 2: STATUS, with the arena). Everything it started is stopped by its
// remembered process ids; temp folders are removed. Port 3939 is refused. Run it from the repository folder.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import zlib from 'node:zlib';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HELP = `node timeline.mjs --out <dir> [options]

Shoots frames every --step seconds from --start to --end, before (the last commit) and after (the working folder),
for each size, then makes one sheet per size with ffmpeg (row 1 before, row 2 after) and a side-by-side picture for
each frame number that differs.

  --out <dir>        where the frames and sheets go (required; outside the repository: use your scratch folder)
  --scenario <file>  what starts the effect: export default async (h) => {}. Time 0 is when it returns.
                     h = { E, click, waitFor, sleep, prompt, sid, side, size, port }
                       E(js)          run js in the page, return its value
                       click(css)     click the element (waits up to 8 s for it)
                       waitFor(css)   wait until the element exists (up to 15 s)
                       prompt(text)   send a prompt to the open session (the mock model); returns at once
  --prompt <text>    without --scenario: send this prompt after the page is open (time 0 = sent)
                     (with neither, time 0 = the page is ready)
  --start <s> --end <s> --step <s>   the frames' times in seconds (default 0, 6, 1.5;
                     or TIMELINE_START, TIMELINE_END, TIMELINE_STEP in the environment)
  --desk | --phone | --size WxH   sizes to shoot, any number (default --desk and --phone)
  --phone-page <n>   the phone page to show before the scenario: 0 MENU, 1 LOG, 2 STATUS/arena (default 2)
  --query <q>        the page's query string without "?"
  --lang ja|en       the screen's language (default ja)
  --rev <commit>     the commit for "before" (default HEAD)
  --before <dir>     use this copy as "before" instead of making one (kept)
  --only before|after  shoot one side only (no sheet rows to compare)
  --port <n>         the before server's port; after uses n+1 (default 3949; 3939 is refused)
  --thumb <px>       the width of one frame in the sheet (default 320)
  --min-diff <pct>   a frame number counts as DIFF from this share of changed pixels (default 0.5)
  --ffmpeg <bin>     ffmpeg to use (default: FFMPEG in the environment, else ffmpeg on PATH)
  --sheet-only       do not shoot: make the sheets and the diff again from the frames already in --out
  --root <dir>       the repository (default: the current folder)
  --dry-run          print the steps and the frame times; start nothing
  --help             this text

Files: <out>/<size>/before-NN.png and after-NN.png (NN = frame number), <out>/sheet-<size>.png,
<out>/<size>/pair-NN.png for each DIFF number, <out>/frames.json (planned and taken times, page errors).
Output: one line per frame number "NN t=1.5s SAME|DIFF x%", page errors, then "done (...)" or "failed" (exit 1).
`;

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const LANG_PREF = 'adhd-herness:lang'; // the localStorage name in web/js/i18n.js
const PARTS = ['server', 'web', 'scripts', 'package.json'];
const DESK = { label: 'desk', width: 1440, height: 900, mobile: false };
const PHONE = { label: 'phone', width: 390, height: 844, mobile: true };

export function parseArgs(argv, env = process.env) {
  const num = (v, name) => {
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) throw new Error(`${name} wants a number of seconds (0 or more)`);
    return n;
  };
  const o = {
    out: null, scenario: null, prompt: null,
    start: num(env.TIMELINE_START ?? 0, 'TIMELINE_START'), end: num(env.TIMELINE_END ?? 6, 'TIMELINE_END'), step: num(env.TIMELINE_STEP ?? 1.5, 'TIMELINE_STEP'),
    sizes: [], phonePage: 2, query: '', lang: 'ja', rev: 'HEAD', before: null, only: null, port: 3949, thumb: 320, minDiff: 0.5,
    ffmpeg: env.FFMPEG || 'ffmpeg', sheetOnly: false, root: process.cwd(), dry: false, help: false,
  };
  const take = (i, name) => {
    if (argv[i + 1] == null || /^--/.test(argv[i + 1])) throw new Error(`${name} needs a value`);
    return argv[i + 1];
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') o.help = true;
    else if (a === '--dry-run') o.dry = true;
    else if (a === '--sheet-only') o.sheetOnly = true;
    else if (a === '--out') o.out = path.resolve(take(i++, a));
    else if (a === '--scenario') o.scenario = path.resolve(take(i++, a));
    else if (a === '--prompt') o.prompt = take(i++, a);
    else if (a === '--start') o.start = num(take(i++, a), a);
    else if (a === '--end') o.end = num(take(i++, a), a);
    else if (a === '--step') o.step = num(take(i++, a), a);
    else if (a === '--desk') o.sizes.push(DESK);
    else if (a === '--phone') o.sizes.push(PHONE);
    else if (a === '--size') {
      const m = /^(\d+)x(\d+)$/.exec(take(i++, a));
      if (!m) throw new Error('--size wants <width>x<height>, e.g. 1280x800');
      o.sizes.push({ label: m[0], width: Number(m[1]), height: Number(m[2]), mobile: false });
    } else if (a === '--phone-page') o.phonePage = Number(take(i++, a));
    else if (a === '--query') o.query = take(i++, a).replace(/^\?/, '');
    else if (a === '--lang') o.lang = take(i++, a);
    else if (a === '--rev') o.rev = take(i++, a);
    else if (a === '--before') o.before = path.resolve(take(i++, a));
    else if (a === '--only') o.only = take(i++, a);
    else if (a === '--port') o.port = Number(take(i++, a));
    else if (a === '--thumb') o.thumb = Number(take(i++, a));
    else if (a === '--min-diff') o.minDiff = Number(take(i++, a));
    else if (a === '--ffmpeg') o.ffmpeg = take(i++, a);
    else if (a === '--root') o.root = path.resolve(take(i++, a));
    else throw new Error(`unknown option ${a} (see --help)`);
  }
  if (o.help) return o;
  if (!o.sizes.length) o.sizes = [DESK, PHONE];
  if (!o.out) throw new Error('--out <dir> is needed (your scratch folder)');
  if (o.step <= 0) throw new Error('--step must be more than 0');
  if (o.end < o.start) throw new Error('--end must not be before --start');
  if (![0, 1, 2].includes(o.phonePage)) throw new Error('--phone-page wants 0, 1 or 2');
  if (!['ja', 'en'].includes(o.lang)) throw new Error('--lang wants ja or en');
  if (o.only && !['before', 'after'].includes(o.only)) throw new Error('--only wants before or after');
  if (!Number.isInteger(o.port) || o.port < 1024 || o.port > 65534) throw new Error('--port wants a port number (1024-65534)');
  if (o.port === 3939 || o.port + 1 === 3939) throw new Error('port 3939 is the server in daily use: use another --port (3949)');
  if (!(o.thumb >= 40)) throw new Error('--thumb wants a width in px (40 or more)');
  if (!Number.isFinite(o.minDiff) || o.minDiff < 0) throw new Error('--min-diff wants a number (0 or more)');
  if (o.scenario && !fs.existsSync(o.scenario)) throw new Error(`--scenario: no file ${o.scenario}`);
  if (o.before && !fs.existsSync(path.join(o.before, 'server', 'index.js'))) throw new Error(`--before: ${o.before} has no server/index.js`);
  if (!fs.existsSync(path.join(o.root, 'scripts', 'lib', 'testserver.mjs'))) throw new Error(`${o.root} is not the Crunch Code repository (run from it, or give --root)`);
  const real = (p) => { try { return fs.realpathSync(path.resolve(p)); } catch { return path.resolve(p); } };
  const cmp = (s) => (process.platform === 'win32' ? s.toLowerCase() : s);
  const inRepo = (p) => {
    if (!p) return false;
    const rel = path.relative(cmp(real(o.root)), cmp(real(p)));
    return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
  };
  if (inRepo(o.out) || inRepo(o.before)) throw new Error('--out and --before must be outside the repository (use your scratch folder)');
  return o;
}

export const frameTimes = (o) => {
  const t = [];
  for (let k = 0; o.start + k * o.step <= o.end + 1e-9; k++) t.push(Math.round((o.start + k * o.step) * 1000) / 1000);
  return t;
};
const nn = (k) => String(k).padStart(2, '0');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// git archive <rev> server web scripts package.json | tar -x, without a shell (tar gets no path: GNU tar from Git
// Bash reads "C:\..." as a remote host, so it runs inside the folder)
export async function makeCopy(root, rev, dest) {
  const git = spawn('git', ['-C', root, 'archive', '--format=tar', rev, ...PARTS], { stdio: ['ignore', 'pipe', 'inherit'] });
  const tar = spawn('tar', ['-x', '-f', '-'], { cwd: dest, stdio: ['pipe', 'inherit', 'inherit'] });
  tar.stdin.on('error', () => {});
  git.stdout.pipe(tar.stdin);
  const done = (p, name, peer) =>
    new Promise((resolve, reject) => {
      p.once('error', (err) => { try { peer.kill(); } catch {} reject(new Error(`${name}: ${err.code || err.message}`)); });
      p.once('close', (code) => resolve(code ?? 1));
    });
  const [g, t] = await Promise.all([done(git, 'git', tar), done(tar, 'tar', git)]);
  if (g !== 0 || t !== 0) throw new Error(`git archive ${rev} failed (git exit ${g}, tar exit ${t})`);
}

let pagePass = null; // the repository's scripts/lib/page-pass.mjs: a change carries the page pass, as from the page
const request = async (port, method, p, body) => {
  const pass = pagePass && pagePass.changes(method) ? await pagePass.passFor(port).catch(() => null) : null;
  return new Promise((resolve, reject) => {
    const data = body ? Buffer.from(JSON.stringify(body)) : null;
    const headers = { ...(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}), ...(pagePass ? pagePass.passHeaders(pass) : {}) };
    const r = http.request({ host: '127.0.0.1', port, path: p, method, headers }, (res) => {
      let b = '';
      res.on('data', (c) => (b += c));
      res.on('end', () => {
        try {
          resolve(JSON.parse(b));
        } catch {
          resolve(b);
        }
      });
    });
    r.on('error', reject);
    r.setTimeout(30000, () => r.destroy(new Error(`${method} ${p}: no answer within 30 s`)));
    r.end(data || undefined);
  });
};

// one side, one size: a fresh server and browser, the scenario, then the frames on time
export async function shootOne({ o, side, size, root, port, scenario, lib, times, dir }) {
  const { keep, startServer, launchBrowser } = lib;
  const world = fs.mkdtempSync(path.join(os.tmpdir(), `crunch-tl-${side}-`));
  keep.dirs.add(world);
  let server = null;
  let browser = null;
  try {
    console.error(`${side} ${size.label}: starting a test server on ${port}…`);
    server = await startServer({ root, world, port, keep, fallbackFixtures: path.join(o.root, 'scripts', 'fixtures') });
    // a session to open, so a prompt has somewhere to go
    const s = await request(port, 'POST', '/api/sessions', { workspace: server.ws });
    const sid = s && s.id ? s.id : null;
    browser = await launchBrowser({ group: true });
    if (!browser) throw new Error('no Chrome / Edge / Chromium found (set CHROME_PATH)');
    keep.track(browser.pid, `browser (${browser.kind})`, process.platform !== 'win32');
    const base = `http://127.0.0.1:${port}`;
    let page = null;
    try {
      page = await browser.page({ width: size.width, height: size.height, mobile: size.mobile, userAgent: size.mobile ? IPHONE : null, logs: true });
      await page.go(`${base}/api/config`);
      await sleep(300);
      await page.eval(`localStorage.setItem(${JSON.stringify(LANG_PREF)}, ${JSON.stringify(o.lang)}); true`);
      await page.go(`${base}/${o.query ? `?${o.query}` : ''}${sid ? `#${sid}` : ''}`);
      for (const end = Date.now() + 10000; Date.now() < end; ) {
        if (await page.eval(`document.readyState === 'complete' && !!document.getElementById('input')`).catch(() => false)) break;
        await sleep(200);
      }
      await sleep(800);
      const E = (js) => page.eval(js);
      if (size.mobile) {
        const turned = await E(`(() => { const p = document.getElementById('m-pager'); if (!p || !p.goPage) return false; p.goPage(${o.phonePage}); return true; })()`).catch(() => false);
        if (!turned) console.error(`${side} ${size.label}: no phone pager (m-pager.goPage): page not turned`);
        await sleep(500);
      }
      const waitFor = async (css, ms = 15000) => {
        for (const end = Date.now() + ms; Date.now() < end; ) {
          if (await E(`!!document.querySelector(${JSON.stringify(css)})`).catch(() => false)) return true;
          await sleep(200);
        }
        console.error(`${side} ${size.label}: waitFor ${css}: not found within ${ms} ms`);
        return false;
      };
      const prompt = async (text) => {
        if (!sid) throw new Error('prompt: no session was made');
        const tr = await request(port, 'POST', `/api/sessions/${sid}/turn`, { content: text, display: { text } });
        if (tr && tr.error) throw new Error(`POST /turn failed: ${JSON.stringify(tr).slice(0, 200)}`);
      };
      const h = {
        E, waitFor, sleep, prompt, sid, side, size: size.label, port,
        async click(css) {
          if (!(await waitFor(css, 8000))) return false;
          await E(`document.querySelector(${JSON.stringify(css)}).click(); true`);
          return true;
        },
      };
      if (scenario) await scenario(h);
      else if (o.prompt) await prompt(o.prompt);
      const t0 = Date.now();
      const taken = [];
      for (let k = 0; k < times.length; k++) {
        const wait = t0 + times[k] * 1000 - Date.now();
        if (wait > 0) await sleep(wait);
        const at = (Date.now() - t0) / 1000;
        await page.shot(path.join(dir, `${side}-${nn(k)}.png`));
        taken.push(Math.round(at * 1000) / 1000);
      }
      return { taken, errors: [...page.errors, ...page.consoleErrors] };
    } finally {
      if (page) {
        await page.send('Page.close').catch(() => {});
        page.close();
      }
    }
  } finally {
    if (browser) {
      await browser.close().catch(() => {});
      keep.stop(browser.pid);
    }
    if (server) await keep.stopAndWait(server.pid);
    await keep.removeDir(world);
  }
}

// ── PNG pixels (8-bit gray/RGB/RGBA, not interlaced: what Chrome's screenshots are) ──
export function readPng(file) {
  const b = fs.readFileSync(file);
  if (b.readUInt32BE(0) !== 0x89504e47) throw new Error(`${file}: not a PNG`);
  let pos = 8, w = 0, h = 0, depth = 0, type = 0, inter = 0;
  const idat = [];
  while (pos < b.length) {
    const len = b.readUInt32BE(pos);
    const t = b.toString('latin1', pos + 4, pos + 8);
    const d = b.subarray(pos + 8, pos + 8 + len);
    if (t === 'IHDR') [w, h, depth, type, inter] = [d.readUInt32BE(0), d.readUInt32BE(4), d[8], d[9], d[12]];
    else if (t === 'IDAT') idat.push(d);
    else if (t === 'IEND') break;
    pos += 12 + len;
  }
  const ch = { 0: 1, 2: 3, 4: 2, 6: 4 }[type];
  if (depth !== 8 || inter || !ch) return { w, h, px: null, ch };
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = w * ch;
  const px = Buffer.alloc(w * h * ch);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const cur = px.subarray(y * stride, (y + 1) * stride);
    for (let x = 0; x < stride; x++) {
      const a = x >= ch ? cur[x - ch] : 0;
      const up = prev[x];
      const c = x >= ch ? prev[x - ch] : 0;
      let v = line[x];
      if (f === 1) v += a;
      else if (f === 2) v += up;
      else if (f === 3) v += (a + up) >> 1;
      else if (f === 4) {
        const p = a + up - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - up), pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? up : c;
      }
      cur[x] = v & 255;
    }
    prev = cur;
  }
  return { w, h, px, ch };
}

// share of pixels whose colour differs by more than 16 in any channel, and their box
export function diffPng(fa, fb) {
  const a = readPng(fa);
  const b = readPng(fb);
  if (a.w !== b.w || a.h !== b.h) return { size: `${a.w}x${a.h} vs ${b.w}x${b.h}` };
  if (!a.px || !b.px || a.ch !== b.ch) return { unread: true };
  let changed = 0, x0 = a.w, y0 = a.h, x1 = -1, y1 = -1;
  for (let y = 0; y < a.h; y++) {
    for (let x = 0; x < a.w; x++) {
      const i = (y * a.w + x) * a.ch;
      let d = false;
      for (let c = 0; c < a.ch && !d; c++) d = Math.abs(a.px[i + c] - b.px[i + c]) > 16;
      if (d) {
        changed++;
        if (x < x0) x0 = x;
        if (y < y0) y0 = y;
        if (x > x1) x1 = x;
        if (y > y1) y1 = y;
      }
    }
  }
  return { pct: (changed / (a.w * a.h)) * 100, box: changed ? `x=${x0} y=${y0} w=${x1 - x0 + 1} h=${y1 - y0 + 1}` : '' };
}

export function ffmpeg(o, args) {
  const r = spawnSync(o.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { encoding: 'utf8', windowsHide: true });
  if (r.error) throw new Error(`ffmpeg did not start (${r.error.code || r.error.message}): give --ffmpeg <bin> or FFMPEG`);
  if (r.status !== 0) throw new Error(`ffmpeg failed: ${(r.stderr || '').trim().split('\n').slice(-2).join(' ')}`);
}

// the sheet: frames of one size, before in row 1 and after in row 2, same column = same frame number
function sheetAndDiff(o, size, times, sides) {
  const dir = path.join(o.out, size.label);
  const have = (s) => times.map((_, k) => path.join(dir, `${s}-${nn(k)}.png`)).filter((f) => fs.existsSync(f)).length;
  const n = Math.min(...sides.map(have));
  if (!n) {
    console.log(`${size.label}: no frames in ${dir}`);
    return { diff: 0, ok: false };
  }
  if (n < times.length) console.log(`${size.label}: only ${n} of ${times.length} frames on every side: the sheet has ${n} columns`);
  const seq = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-tl-seq-'));
  try {
    let i = 0;
    for (const s of sides) for (let k = 0; k < n; k++) fs.copyFileSync(path.join(dir, `${s}-${nn(k)}.png`), path.join(seq, `f-${String(i++).padStart(3, '0')}.png`));
    const sheet = path.join(o.out, `sheet-${size.label}.png`);
    ffmpeg(o, ['-i', path.join(seq, 'f-%03d.png'), '-vf', `scale=${o.thumb}:-2,tile=${n}x${sides.length}:padding=6:margin=6:color=0x404040`, '-frames:v', '1', sheet]);
    console.log(`sheet ${size.label}: ${sheet}  (${sides.length > 1 ? 'row 1 before, row 2 after; ' : `row 1 ${sides[0]}; `}column k = frame k)`);
  } finally {
    fs.rmSync(seq, { recursive: true, force: true });
  }
  // pairs from an earlier run (another --min-diff) would look like this run's DIFF
  for (const f of fs.readdirSync(dir)) if (/^pair-\d+\.png$/.test(f)) fs.rmSync(path.join(dir, f));
  if (sides.length < 2) return { diff: 0, ok: true };
  let diff = 0;
  for (let k = 0; k < n; k++) {
    const fb = path.join(dir, `before-${nn(k)}.png`);
    const fa = path.join(dir, `after-${nn(k)}.png`);
    const d = diffPng(fb, fa);
    const head = `${size.label} ${nn(k)} t=${times[k]}s`;
    if (d.size) console.log(`${head} SIZE ${d.size}`);
    else if (d.unread) console.log(`${head} ?    (PNG kind not read)`);
    else if (d.pct >= o.minDiff) {
      diff++;
      const pair = path.join(dir, `pair-${nn(k)}.png`);
      ffmpeg(o, ['-i', fb, '-i', fa, '-filter_complex', 'hstack=inputs=2', pair]);
      console.log(`${head} DIFF ${d.pct.toFixed(2)}%  box ${d.box}  pair ${pair}`);
    } else console.log(`${head} SAME ${d.pct.toFixed(2)}%`);
  }
  return { diff, ok: true };
}

export async function captureTools(root) {
  const load = (name) => import(pathToFileURL(path.join(root, 'scripts', 'lib', name + '.mjs')).href);
  const lib = await load('testserver');
  const { launchBrowser } = await load('cdp');
  pagePass = await load('page-pass').catch(() => null);
  return { ...lib, keep: lib.keeper({ log: console.error }), launchBrowser };
}

async function main() {
  let o;
  try {
    o = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`error: ${e.message}`);
    process.exit(2);
  }
  if (o.help) return void process.stdout.write(HELP);
  const times = frameTimes(o);
  const sides = ['before', 'after'].filter((s) => !o.only || o.only === s);
  const trigger = o.scenario ? path.basename(o.scenario) : o.prompt ? `prompt "${o.prompt}"` : 'none (time 0 = page ready)';
  console.error(`frames: ${times.length} at ${times.map((t) => `${t}s`).join(' ')}`);
  if (!o.sheetOnly) {
    const steps = [
      ...(sides.includes('before') ? [o.before ? `before = ${o.before} (kept)` : `before = git archive ${o.rev} (${PARTS.join(' ')}) into a temp folder`] : []),
      ...sides.flatMap((s) => o.sizes.map((z) => `${s} ${z.label} ${z.width}x${z.height}: fresh test server on ${s === 'before' ? o.port : o.port + 1}, lang ${o.lang}${z.mobile ? `, phone page ${o.phonePage}` : ''}, scenario: ${trigger}, then the frames`)),
      'stop each server and browser by its own process id, remove the temp folders',
    ];
    steps.forEach((s, i) => console.error(`${i + 1}. ${s}`));
  }
  console.error(`${o.sheetOnly ? '1' : 'then'}. ffmpeg (${o.ffmpeg}): sheet-<size>.png per size, frame diff before vs after, pair-NN.png for each DIFF`);
  if (o.dry) return void console.log('(dry run: nothing started)');

  fs.mkdirSync(o.out, { recursive: true });
  const record = { rev: o.before ? null : o.rev, lang: o.lang, times, sizes: {} };
  let failed = false;
  if (!o.sheetOnly) {
    const lib = await captureTools(o.root);
    const { keep } = lib;
    let scenario = null;
    if (o.scenario) {
      scenario = (await import(pathToFileURL(o.scenario).href)).default;
      if (typeof scenario !== 'function') {
        console.error('error: the scenario module has no default function');
        process.exit(2);
      }
    }
    let copy = null;
    try {
      for (const side of sides) {
        let root = o.root;
        if (side === 'before') {
          if (o.before) root = o.before;
          else {
            copy = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-tl-copy-'));
            keep.dirs.add(copy);
            await makeCopy(o.root, o.rev, copy);
            console.error(`before: ${o.rev} copied`);
            root = copy;
          }
        }
        for (const size of o.sizes) {
          const dir = path.join(o.out, size.label);
          fs.mkdirSync(dir, { recursive: true });
          for (const f of fs.readdirSync(dir)) if (f.startsWith(`${side}-`)) fs.rmSync(path.join(dir, f));
          try {
            const r = await shootOne({ o, side, size, root, port: side === 'before' ? o.port : o.port + 1, scenario, lib, times, dir });
            (record.sizes[size.label] ||= {})[side] = r;
            const late = r.taken.map((t, k) => t - times[k]).filter((d) => d > o.step / 2).length;
            if (late) console.log(`${side} ${size.label}: ${late} frame(s) taken more than ${o.step / 2}s late (a slow screenshot): use a larger --step`);
          } catch (e) {
            console.log(`✗ ${side} ${size.label}: ${e.message}`);
            failed = true;
          }
        }
      }
    } finally {
      if (copy) await keep.removeDir(copy);
    }
  }
  let diffs = 0;
  let errors = 0;
  for (const size of o.sizes) {
    try {
      const r = sheetAndDiff(o, size, times, sides);
      diffs += r.diff;
      if (!r.ok) failed = true;
    } catch (e) {
      console.log(`✗ sheet ${size.label}: ${e.message}`);
      failed = true;
    }
  }
  for (const [label, bySide] of Object.entries(record.sizes)) {
    for (const [side, r] of Object.entries(bySide)) {
      for (const e of r.errors) console.log(`page error (${side} ${label}): ${e}`);
      errors += r.errors.length;
    }
  }
  if (!o.sheetOnly) fs.writeFileSync(path.join(o.out, 'frames.json'), JSON.stringify(record, null, 2));
  console.log(failed ? 'failed' : `done (${diffs} DIFF, ${errors} page errors)`);
  process.exitCode = failed ? 1 : 0;
}

// run only as a script, also when started through a link (the skills' folder of links is junctions on Windows)
function startedAsScript() {
  if (!process.argv[1]) return false;
  const real = (p) => {
    try {
      return fs.realpathSync.native(p);
    } catch {
      return path.resolve(p);
    }
  };
  const a = real(process.argv[1]);
  const b = real(fileURLToPath(import.meta.url));
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}
if (startedAsScript()) {
  await main();
  process.exit(process.exitCode || 0);
}
