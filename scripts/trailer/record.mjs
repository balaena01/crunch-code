// The release trailer's app footage (docs: the GameMaster plan for the trailer). Plays each scene of scenes.mjs on a
// throwaway test server (the mock model, the fake CLIs, a data folder in the system temp folder) in a headless
// Chrome / Edge, frame by frame on the page's own clock (inject.mjs), and pipes the frames straight into ffmpeg: no
// frame is kept on disk. No real model is called; port 3939 is never used; the real data folder is not touched.
//
//   node scripts/trailer/record.mjs --out <dir> [--scene 01-thinking,take-demo | all] [--lang ja|en]
//        [--fps 60] [--scale 1] [--port 3973] [--quality 95] [--format mp4|webm] [--crf 14] [--no-cuts]
//        [--min-free-gb 3] [--list]
//
//   --out        where the videos go: <out>/<lang>/<scene>.mp4, the cut parts of a take next to it, stills/<name>.png
//                (the browser's profile folder is <out>/.browser-profiles)
//   --scene      scene names (comma separated), "all" (default)
//   --lang       the screen's language (ja: default; en: English words everywhere, content.mjs)
//   --fps        frames per second (default 60)
//   --scale      a desk scene's device pixel ratio (1: 1920×1080; 2: 3840×2160). A phone scene is always 3
//   --quality    the JPEG quality of each frame on its way to ffmpeg (default 95)
//   --format     mp4 (H.264, yuv420p, CRF 14) or webm (VP9, CRF 20)
//   --crf        the H.264 CRF (default 14). At --scale 2 the ARENA's dot patterns make CRF 14 about 17 MB a second:
//                18 is a third of that and still sharp
//   --no-cuts    do not write a take's cut parts (edit.mjs reads the whole take)
//   --min-free-gb  stop before a scene when the output drive has less free space than this (default 3)
//
// At --scale 2 each run holds a 4K browser page and a 4K encoder in memory (a few GB): run one or two at a time, or
// Windows grows its page file on the system drive.
//
// Needs ffmpeg on PATH (it is not installed by this script).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from '../lib/cdp.mjs';
import { keeper, request, startServer } from '../lib/testserver.mjs';
import { injectSource } from './inject.mjs';
import { chatReplay, raidReplay, maskPairs, SHOWN_FOLDER, SESSION_TITLE } from './content.mjs';
import { SCENES, RECTS } from './scenes.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// in every scene: the USAGE button's fullest-window number and its orange / red warning (the test server's fake
// usage) are not shown; the button keeps its plain look
const TRAILER_CSS = '#btn-usage .usage-pct { display: none !important; } #btn-usage.warm, #btn-usage.hot { border-color: var(--line) !important; color: var(--ink2) !important; }';

export function parseArgs(argv) {
  const o = { out: '', scenes: 'all', lang: 'ja', preset: 'v3', tmp: '', fps: 60, scale: 1, port: 3973, quality: 95, format: 'mp4', crf: 14, minFreeGb: 3, list: false };
  const take = (i, n) => {
    if (argv[i + 1] == null || /^--/.test(argv[i + 1])) throw new Error(`${n} needs a value`);
    return argv[i + 1];
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out') o.out = path.resolve(take(i++, a));
    else if (a === '--scene') o.scenes = take(i++, a);
    else if (a === '--lang') o.lang = take(i++, a);
    else if (a === '--preset') o.preset = take(i++, a);
    else if (a === '--tmp') o.tmp = path.resolve(take(i++, a));
    else if (a === '--fps') o.fps = Number(take(i++, a));
    else if (a === '--scale') o.scale = Number(take(i++, a));
    else if (a === '--port') o.port = Number(take(i++, a));
    else if (a === '--quality') o.quality = Number(take(i++, a));
    else if (a === '--format') o.format = take(i++, a);
    else if (a === '--crf') o.crf = Number(take(i++, a));
    else if (a === '--no-cuts') o.noCuts = true;
    else if (a === '--min-free-gb') o.minFreeGb = Number(take(i++, a));
    else if (a === '--list') o.list = true;
    else throw new Error(`unknown option ${a}`);
  }
  if (!['ja', 'en'].includes(o.lang)) throw new Error('--lang is ja or en');
  if (!['v3', 'v4'].includes(o.preset)) throw new Error('--preset is v3 or v4');
  if (!['mp4', 'webm'].includes(o.format)) throw new Error('--format is mp4 or webm');
  if (!(o.fps > 0 && o.fps <= 120)) throw new Error('--fps is 1 … 120');
  if (o.port === 3939) throw new Error('port 3939 is the server in daily use');
  return o;
}

// free space (GB) on the drive of a folder (Windows: PowerShell; elsewhere df)
function freeGb(dir) {
  try {
    if (process.platform === 'win32') {
      const drive = path.parse(path.resolve(dir)).root.replace(/[\\/:]+$/, '');
      return Number(execFileSync('powershell', ['-NoProfile', '-Command', `(Get-PSDrive ${drive}).Free`], { encoding: 'utf8' }).trim()) / 1e9;
    }
    const out = execFileSync('df', ['-k', dir], { encoding: 'utf8' }).trim().split('\n').pop().split(/\s+/);
    return (Number(out[3]) * 1024) / 1e9;
  } catch {
    return Infinity;
  }
}

function encoder(file, fps, format, crf = 14) {
  const enc = format === 'webm' ? ['-c:v', 'libvpx-vp9', '-crf', '20', '-b:v', '0', '-row-mt', '1', '-pix_fmt', 'yuv420p'] : ['-c:v', 'libx264', '-preset', 'medium', '-crf', String(crf), '-pix_fmt', 'yuv420p', '-movflags', '+faststart'];
  const ff = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(fps), '-c:v', 'mjpeg', '-i', '-', ...enc, '-r', String(fps), file], { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true });
  let err = '';
  ff.stderr.on('data', (d) => (err += d));
  const done = new Promise((resolve, reject) => ff.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg ${code}: ${err.slice(0, 400)}`)))));
  return {
    async write(buf) {
      if (!ff.stdin.write(buf)) await once(ff.stdin, 'drain');
    },
    async end() {
      ff.stdin.end();
      await done;
    },
  };
}

function cut(src, dst, from, to, format) {
  const enc = format === 'webm' ? ['-c:v', 'libvpx-vp9', '-crf', '20', '-b:v', '0', '-row-mt', '1'] : ['-c:v', 'libx264', '-preset', 'medium', '-crf', '14', '-pix_fmt', 'yuv420p', '-movflags', '+faststart'];
  const r = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-ss', from.toFixed(3), '-i', src, '-t', Math.max(0.1, to - from).toFixed(3), ...enc, dst], { encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error(`ffmpeg cut ${path.basename(dst)}: ${(r.stderr || '').slice(0, 300)}`);
}

// a scene's frames → its video (+ cut parts and stills)
async function recordScene(browser, scene, o, env) {
  const { lang, fps } = o;
  const port = env.port || o.port;
  const rectsDef = env.rects || RECTS;
  const size = scene.size || { width: 1920, height: 1080, dpr: 1 };
  const dpr = size.mobile ? size.dpr || 3 : (size.dpr || 1) * o.scale;
  const page = await browser.page({ width: size.width, height: size.height, mobile: !!size.mobile, userAgent: size.mobile ? IPHONE : null });
  const E = (js) => page.eval(js);
  const ctx = {
    lang,
    E,
    page,
    port,
    sleep,
    req: (m, p, b) => request(port, m, p, b),
    click: (sel) => E(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.click(); return true; })()`),
    // one key press as the browser gets it from a keyboard (keydown → the text → keyup) in the focused field
    key: async (ch) => {
      const k = ch === '\n' ? { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' } : { key: ch, text: ch, unmodifiedText: ch };
      for (const ev of [{ type: 'keyDown', ...k }, { type: 'keyUp', key: k.key, code: k.code, windowsVirtualKeyCode: k.windowsVirtualKeyCode }]) {
        const r = await page.send('Input.dispatchKeyEvent', ev);
        if (r && r.error) throw new Error(`key ${JSON.stringify(ch)}: ${r.error.message}`);
      }
    },
    // a key held down (keyDown now, keyUp later) in the focused element: Space or Enter
    keyDown: (key) => keyEvent('keyDown', key),
    keyUp: (key) => keyEvent('keyUp', key),
    // a point of an element (fx, fy of its box; 0.5, 0.5 is the middle) in CSS px, or null when it is not there
    point: (sel, fx = 0.5, fy = 0.5) =>
      E(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left + r.width * ${Number(fx)}, y: r.top + r.height * ${Number(fy)} }; })()`),
    // the mouse's left button at a point: press(p) holds it down until release(p); tap(p) is both at once
    press: (p) => mouse('mousePressed', p),
    release: (p) => mouse('mouseReleased', p),
    tap: async (p) => {
      await mouse('mousePressed', p);
      await mouse('mouseReleased', p);
    },
  };
  async function keyEvent(type, key) {
    const k = key === ' ' ? { key: ' ', code: 'Space', windowsVirtualKeyCode: 32 } : { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 };
    const r = await page.send('Input.dispatchKeyEvent', { type, ...k });
    if (r && r.error) throw new Error(`${type} ${JSON.stringify(key)}: ${r.error.message}`);
  }
  async function mouse(type, p) {
    if (!p) throw new Error(`${type}: no point (the element is not on the page)`);
    const r = await page.send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 });
    if (r && r.error) throw new Error(`${type}: ${r.error.message}`);
  }
  try {
    const setup = scene.setup ? await scene.setup(ctx) : {};
    await page.send('Emulation.setDeviceMetricsOverride', { width: size.width, height: size.height, deviceScaleFactor: dpr, mobile: !!size.mobile });
    const mask = [...((scene.mask && scene.mask[lang]) || []), ...env.mask];
    // the empty session's welcome box stays only where the scene wants it (the logo at the end)
    const css = `${TRAILER_CSS}\n${scene.keepWelcome ? '' : '.msg.sys.empty-hint { display: none !important; }\n'}${scene.css || ''}`;
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: injectSource({ seed: 7, mask, replays: env.replays, lang, css }) });
    const hash = setup.hash || env.sessionId;
    await page.go(`${env.base}/${scene.query || ''}${hash ? `#${hash}` : ''}`);
    // the page starts up: the clock is stepped, nothing is kept (until the app is there and `skip` seconds passed)
    const dt = 1000 / fps;
    let steps = 0;
    for (let i = 0; i < 600; i++) {
      const ok = await E(`!!(window.__trailer && document.getElementById('btn-send'))`).catch(() => false);
      if (ok) break;
      await sleep(50);
    }
    const skipSteps = Math.round((scene.skip || 1) * fps);
    for (; steps < skipSteps; steps++) {
      await E(`__trailer.step(${dt})`);
      if (steps % 10 === 0) await sleep(15); // the server's answers (page start-up) come in real time
    }
    // the take
    const frames = Math.round(scene.seconds * fps);
    const dir = path.join(o.out, lang);
    fs.mkdirSync(path.join(dir, 'stills'), { recursive: true });
    const ext = o.format === 'webm' ? 'webm' : 'mp4';
    const file = path.join(dir, `${scene.name}.${ext}`);
    const enc = encoder(file, fps, o.format, o.crf);
    const at = [...(scene.at || [])].sort((a, b) => a[0] - b[0]);
    const markDefs = Object.entries(scene.marks || {});
    const marks = {};
    const atMark = [...(scene.atMark || [])];
    const stillsFor = scene.stills || (() => []);
    const stillsDone = new Set();
    const markExpr = markDefs.length ? `[${markDefs.map(([, d]) => `!!(${typeof d === 'string' ? d : d.expr})`).join(',')}]` : '[]';
    // where the parts of the screen are (CSS px [x, y, w, h], the first time each one is on the page): edit.mjs moves
    // its camera to them (the ARENA, the COMBO box, the Cr counter …)
    const rects = {};
    const rectsExpr = `(() => { const o = {}; for (const [k, s] of Object.entries(${JSON.stringify(rectsDef)})) { const el = document.querySelector(s); if (!el) continue; const r = el.getBoundingClientRect(); if (r.width > 4 && r.height > 4 && r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight) o[k] = [r.left, r.top, r.width, r.height].map((v) => Math.round(v)); } return o; })()`;
    const t0 = Date.now();
    for (let f = 0; f < frames; f++) {
      const t = f / fps;
      while (at.length && at[0][0] <= t) await at.shift()[1](ctx);
      if (scene.each) await scene.each(ctx, t, fps);
      for (let i = atMark.length - 1; i >= 0; i--) {
        const [m, after, fn] = atMark[i];
        if (marks[m] != null && t >= marks[m] + after) {
          atMark.splice(i, 1);
          await fn(ctx);
        }
      }
      const seen = await E(`__trailer.step(${dt}).then(() => ${markExpr})`);
      markDefs.forEach(([name, d], i) => {
        if (marks[name] == null && seen[i] && (typeof d === 'string' || marks[d.after] != null)) marks[name] = t;
      });
      if (f % 15 === 0 && Object.keys(rects).length < Object.keys(rectsDef).length) {
        for (const [k, r] of Object.entries(await E(rectsExpr))) if (!rects[k]) rects[k] = r;
      }
      const shot = await page.send('Page.captureScreenshot', { format: 'jpeg', quality: o.quality, optimizeForSpeed: true });
      if (shot.error) throw new Error(shot.error.message);
      await enc.write(Buffer.from(shot.result.data, 'base64'));
      // stills: a lossless picture of this frame
      for (const s of stillsFor(marks)) {
        if (stillsDone.has(s.name) || t < s.at) continue;
        stillsDone.add(s.name);
        const png = await page.send('Page.captureScreenshot', { format: 'png' });
        if (!png.error) fs.writeFileSync(path.join(dir, 'stills', `${s.name}.png`), Buffer.from(png.result.data, 'base64'));
      }
      if (f % (fps * 5) === 0 && f) process.stdout.write(`  ${scene.name}: ${(t).toFixed(0)} s of ${scene.seconds} (${((Date.now() - t0) / f).toFixed(0)} ms a frame)\n`);
    }
    await enc.end();
    // the marks next to the video (edit.mjs lines the cuts up on them: the BOSS, the SEND, the turn's end)
    fs.writeFileSync(path.join(dir, `${scene.name}.json`), JSON.stringify({ scene: scene.name, seconds: scene.seconds, fps, size: { width: size.width, height: size.height, dpr }, marks, rects }, null, 2));
    const made = [{ file, seconds: scene.seconds }];
    if (scene.cuts && !o.noCuts) {
      for (const c of scene.cuts(marks)) {
        const dst = path.join(dir, `${c.name}.${ext}`);
        const from = Math.max(0, c.from);
        const to = Math.min(scene.seconds, c.to);
        cut(file, dst, from, to, o.format);
        made.push({ file: dst, seconds: +(to - from).toFixed(2) });
      }
    }
    const errors = page.errors.filter((e) => !/favicon/i.test(e));
    return { made, marks, errors, msPerFrame: Math.round((Date.now() - t0) / Math.max(1, frames)) };
  } finally {
    page.close();
  }
}

async function main() {
  let o;
  try {
    o = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`record: ${e.message} (see the top of scripts/trailer/record.mjs)`);
    process.exit(2);
  }
  const presetMod = o.preset === 'v4' ? await import('./scenes-v4.mjs') : { SCENES, RECTS };
  const contentMod = o.preset === 'v4' ? await import('./content-v4.mjs') : { chatReplay, raidReplay, maskPairs, SHOWN_FOLDER, SESSION_TITLE };
  const activeScenes = presetMod.SCENES;
  const activeRects = presetMod.RECTS;
  if (o.list) {
    for (const s of activeScenes) console.log(`${s.name.padEnd(24)} ${s.seconds} s  ${s.about}`);
    return;
  }
  if (!o.out) {
    console.error('record: --out <dir> is needed');
    process.exit(2);
  }
  if (spawnSync('ffmpeg', ['-version'], { windowsHide: true }).status !== 0) {
    console.error('record: ffmpeg is not on PATH (this script does not install it)');
    process.exit(4);
  }
  // the scenes marked last run after the others (they leave sessions behind on the server)
  const ordered = [...activeScenes.filter((s) => !s.last), ...activeScenes.filter((s) => s.last)];
  const wanted = o.scenes === 'all' ? ordered : o.scenes.split(',').map((n) => activeScenes.find((s) => s.name === n.trim()) || (() => { throw new Error(`no scene ${n}`); })());
  fs.mkdirSync(o.out, { recursive: true });
  const keep = keeper();
  const tmpBase = o.tmp || os.tmpdir();
  fs.mkdirSync(tmpBase, { recursive: true });
  const world = fs.mkdtempSync(path.join(tmpBase, 'crunch-trailer-'));
  keep.dirs.add(world);
  const ws = path.join(world, 'crunch-demo');
  fs.mkdirSync(path.join(ws, 'server'), { recursive: true });
  fs.mkdirSync(path.join(ws, 'web', 'js'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'README.md'), '# crunch-demo\n');
  fs.writeFileSync(path.join(ws, 'package.json'), '{ "name": "crunch-demo", "private": true }\n');
  fs.writeFileSync(path.join(ws, 'server', 'agent.js'), '// TODO approval flow\n');
  fs.writeFileSync(path.join(ws, 'web', 'js', 'arena.js'), 'export {};\n');
  if (o.preset === 'v4' && contentMod.pipelineWorkflowV4) {
    fs.mkdirSync(path.join(ws, 'src', 'login'), { recursive: true });
    fs.mkdirSync(path.join(ws, 'scripts'), { recursive: true });
    fs.mkdirSync(path.join(ws, '.crunch-code', 'workflows'), { recursive: true });
    fs.writeFileSync(path.join(ws, 'src', 'login', 'LoginForm.tsx'), 'export function LoginForm() { return null; }\n');
    fs.writeFileSync(path.join(ws, 'scripts', 'test-login.js'), 'console.log("12/12 passed");\n');
    fs.writeFileSync(path.join(ws, '.crunch-code', 'workflows', 'login-ship.json'), JSON.stringify(contentMod.pipelineWorkflowV4(o.lang), null, 2));
  }
  let browser = null;
  const results = [];
  try {
    const server = await startServer({ root: ROOT, world, port: o.port, keep, env: { CRUNCH_WORKSPACE: ws, CRUNCH_SETUP: 'off', CRUNCH_MOCK_SPEED: '2', CRUNCH_LANG: o.lang } });
    console.log(`server: ${server.base} (pid ${server.pid}); the folder shows as ${contentMod.SHOWN_FOLDER}`);
    // one session for the scenes (a REPLAY turn plays on the page only, so it stays empty on the server)
    const made = await request(o.port, 'POST', '/api/sessions', { workspace: ws });
    if (!made || !made.id) throw new Error(`no session: ${JSON.stringify(made).slice(0, 200)}`);
    await request(o.port, 'PATCH', `/api/sessions/${made.id}`, { title: contentMod.SESSION_TITLE[o.lang] || contentMod.SESSION_TITLE.ja });
    const baseEnv = {
      sessionId: made.id,
      base: server.base,
      port: o.port,
      rects: activeRects,
      mask: contentMod.maskPairs({ world, home: os.homedir(), user: os.userInfo().username }),
      replays: { '/dev/replay.json': contentMod.chatReplay(ROOT, o.lang), '/dev/raid-replay.json': contentMod.raidReplay(ROOT, o.lang) },
    };
    let isoIdx = 0;
    for (const scene of wanted) {
      const free = freeGb(o.out);
      if (free < o.minFreeGb) {
        console.log(`stopped before ${scene.name}: ${free.toFixed(1)} GB free (under ${o.minFreeGb} GB)`);
        break;
      }
      console.log(`scene ${scene.name} (${scene.seconds} s, ${free.toFixed(1)} GB free)`);
      let isoSrv = null;
      let sceneEnv = baseEnv;
      if (scene.isolatedServer) {
        const isoPort = o.port + 1 + (isoIdx++ % 10);
        const isoWorld = fs.mkdtempSync(path.join(tmpBase, `crunch-trailer-iso-`));
        keep.dirs.add(isoWorld);
        isoSrv = await startServer({ root: ROOT, world: isoWorld, port: isoPort, keep, env: { CRUNCH_WORKSPACE: ws, CRUNCH_SETUP: 'off', CRUNCH_MOCK_SPEED: '2', CRUNCH_LANG: o.lang } });
        const isoMade = await request(isoPort, 'POST', '/api/sessions', { workspace: ws });
        if (isoMade && isoMade.id) await request(isoPort, 'PATCH', `/api/sessions/${isoMade.id}`, { title: contentMod.SESSION_TITLE[o.lang] || contentMod.SESSION_TITLE.ja });
        const isoPairs = contentMod.maskPairs({ world: isoWorld, home: os.homedir(), user: os.userInfo().username });
        // Specific workspace paths must run before generic home ('~') replacements so scratch paths never leak.
        const specific = [...baseEnv.mask.filter(([, to]) => to !== '~'), ...isoPairs.filter(([, to]) => to !== '~')];
        const generic = baseEnv.mask.filter(([, to]) => to === '~');
        sceneEnv = {
          ...baseEnv,
          sessionId: (isoMade && isoMade.id) || '',
          base: isoSrv.base,
          port: isoPort,
          mask: [...specific, ...generic],
        };
      }
      // a browser of its own for each scene: a new private context, so nothing a scene before left in the page's
      // storage (drafts, settings, this page's record) changes it. A scene that takes too long is stopped
      browser = await launchBrowser({ profiles: path.join(o.out, '.browser-profiles') });
      if (!browser) throw new Error('no Chrome or Edge found');
      keep.track(browser.pid, 'browser');
      const limitMs = Math.max(120000, scene.seconds * o.fps * 1500);
      let timer = null;
      try {
        const r = await Promise.race([
          recordScene(browser, scene, o, sceneEnv),
          new Promise((_, reject) => {
            timer = setTimeout(() => {
              browser.close().catch(() => {});
              reject(new Error(`took longer than ${Math.round(limitMs / 1000)} s: stopped`));
            }, limitMs);
          }),
        ]);
        results.push({ scene: scene.name, ...r });
        for (const m of r.made) console.log(`  → ${m.file} (${m.seconds} s)`);
        if (Object.keys(r.marks).length) console.log(`  marks: ${JSON.stringify(r.marks)}`);
        if (r.errors.length) console.log(`  page errors: ${r.errors.slice(0, 3).join(' | ')}`);
        console.log(`  ${r.msPerFrame} ms a frame`);
      } catch (e) {
        console.log(`  ✗ ${scene.name}: ${e.message}`);
        results.push({ scene: scene.name, error: e.message });
      } finally {
        clearTimeout(timer);
        const pid = browser.pid;
        await browser.close();
        keep.stop(pid);
        browser = null;
        if (isoSrv) await keep.stopAndWait(isoSrv.pid);
      }
    }
  } finally {
    if (browser) await browser.close();
    keep.stopAll();
  }
  fs.writeFileSync(path.join(o.out, `${o.lang}-results.json`), JSON.stringify(results, null, 2));
  if (results.some((r) => r.error)) process.exitCode = 1;
}

main().catch((e) => {
  console.error(`record: ${e.stack || e.message}`);
  process.exit(1);
});
