// How heavy the page is: the main thread's work per second on fixed screens, in a headless Chrome / Edge, against
// a throwaway server of its own (the fake AIs from scripts/fixtures, a data folder in the output folder,
// CRUNCH_USAGE_AUTO=off). No real model is called and the real data folder is not touched. Not run in CI (it needs
// a browser, and the numbers depend on the machine).
//
//   node scripts/perf.mjs                          the idle screens (desktop, phone LOG page, phone ARENA page)
//   node scripts/perf.mjs --only all               every screen below
//   node scripts/perf.mjs --only tool-desk,taps-phone
//   node scripts/perf.mjs --base <dir>             measure an older copy first, then this one, and compare
//   node scripts/perf.mjs --root <dir>             measure another copy instead of this repository
//   options: --port 3943 (never 3939) · --window 8000 (ms per screen) · --out <dir> (default: a new folder in the
//            system temp folder; the numbers, the screenshots and results.jsonl are kept there)
//
// An older copy for --base (it needs server/, web/ and scripts/ of that commit; the repository is not changed):
//   mkdir /tmp/crunch-before && git archive HEAD~1 server web scripts package.json | tar -x -C /tmp/crunch-before
//
// Each screen: CDP Performance.getMetrics before and after the window → per second TaskDuration (% of one core),
// ScriptDuration (%), LayoutCount and RecalcStyleCount; then 2 s of counters: texImage2D (the ARENA sent to the GPU),
// drawArrays (the screen pass drawn) and animation frames; then a screenshot.
// Screens: idle-desk · idle-phone (LOG page, then the ARENA page) · turn-phone (LOG page during a long command, then
// back to the ARENA page: sameFrame = it is drawn on the first frame it shows, two screenshots; then the ARENA
// page) · tool-desk · think-desk · wait-desk · result-desk · taps-phone · boss-desk. Checks that are not in "all":
// react (a tap on a calm screen is drawn on the next frame; a colour stage change alone is drawn without sending),
// profile (a CPU profile of the idle screens, top functions), anims (the CSS animations running on the idle
// desktop page).
//
// The browser it starts is closed the normal way (CDP Browser.close; after 5 s, by its process id with its child
// processes, lib/cdp.mjs), and the server is stopped by the process id it remembered when it started it (with its
// child processes): at the end, when a step fails, on Ctrl+C and after the time limit (PERF_LIMIT ms, 20 min). If
// this script itself is killed from outside, a small watcher process next to each of them stops it. The server's
// data folder is made inside the output folder and removed at the end. The browser uses one of the profile folders
// that are kept and used again (<data folder>/browser-profiles, lib/cdp.mjs). It refuses to start when the port
// already answers (a server that is not its own) and refuses port 3939.
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from './lib/cdp.mjs';

const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const opt = (name, def) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] != null ? argv[i + 1] : def;
};
const ROOT = path.resolve(opt('root', HERE));
const BASE_ROOT = opt('base', null) ? path.resolve(opt('base')) : null;
const PORT = Number(opt('port', 3943));
const WINDOW = Number(opt('window', 8000));
const OUT = path.resolve(opt('out', path.join(os.tmpdir(), `crunch-perf-${new Date().toISOString().replace(/[:.]/g, '-')}`)));
const LIMIT = Number(process.env.PERF_LIMIT || 20 * 60 * 1000);
const BASE = `http://127.0.0.1:${PORT}`;
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const GROUPS = {
  idle: ['idle-desk', 'idle-phone'],
  all: ['idle-desk', 'idle-phone', 'turn-phone', 'tool-desk', 'think-desk', 'wait-desk', 'result-desk', 'taps-phone', 'boss-desk'],
};
const KNOWN = [...GROUPS.all, 'react', 'profile', 'anims'];
const ONLY = opt('only', 'idle')
  .split(',')
  .flatMap((s) => GROUPS[s] || [s])
  .filter(Boolean);
const unknown = ONLY.filter((s) => !KNOWN.includes(s));
if (unknown.length) {
  console.error(`unknown screen: ${unknown.join(', ')} (known: ${KNOWN.join(', ')}, or idle / all)`);
  process.exit(3);
}

// ── what this script started, and stopping it (by the remembered process ids) ──
// live: pid → { name, group (its own process group outside Windows), watcher (pid of its watcher, below) }
const live = new Map();
const dirs = new Set(); // throwaway folders to remove at the end
function killTree(pid, group) {
  try {
    if (process.platform === 'win32') execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
    else process.kill(group ? -pid : pid, 'SIGKILL');
  } catch {
    // already gone
  }
}
// If this script itself is killed from outside (no exit handler runs then), a small watcher started next to each
// process stops it: the watcher holds a pipe from this script, and when the pipe closes (this script is gone) it
// stops the process id it was given, with its child processes. When this script stops a process itself, it stops
// that watcher first with a plain kill (then the watcher's own code does not run).
const WATCHER = `
const pid = Number(process.argv[1]);
const done = () => {
  try {
    if (process.platform === 'win32') require('child_process').execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
    else process.kill(-pid, 'SIGKILL');
  } catch {}
  process.exit(0);
};
process.stdin.on('end', done);
process.stdin.on('error', done);
process.stdin.on('data', () => {});
process.stdin.resume();
`;
function track(pid, name, group) {
  const w = spawn(process.execPath, ['-e', WATCHER, String(pid)], { detached: true, stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
  w.unref();
  w.stdin.on('error', () => {});
  w.stdin.unref();
  live.set(pid, { name, group, watcher: w.pid });
  console.log(`  started ${name}: pid ${pid}`);
}
function stop(pid) {
  const p = live.get(pid);
  if (!p) return;
  try {
    process.kill(p.watcher);
  } catch {
    // the watcher is gone already
  }
  killTree(pid, p.group);
  live.delete(pid);
}
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
// stop it and wait (up to 5 s) until the process is gone, so its files are no longer held
async function stopAndWait(pid) {
  stop(pid);
  for (let i = 0; i < 50 && alive(pid); i++) await sleep(100);
}
// a folder whose files a process that is just going away may still hold (a browser's child processes take a few
// seconds): quick tries for up to about 5 s. (rmSync's own maxRetries waits up to seconds per held file, which
// takes minutes on a browser profile.)
async function removeDir(dir) {
  for (let i = 0; i < 10 && fs.existsSync(dir); i++) {
    try {
      await fs.promises.rm(dir, { recursive: true, force: true });
    } catch {
      await sleep(500);
    }
  }
  if (fs.existsSync(dir)) console.log(`  (could not remove ${dir})`);
  dirs.delete(dir);
}
// on the way out (synchronous): stop everything, one quick try at the folders
function stopAll() {
  for (const pid of [...live.keys()]) stop(pid);
  for (const dir of [...dirs]) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // still held: the temp folder keeps it
    }
  }
  dirs.clear();
}
process.on('exit', stopAll); // also runs on process.exit() and a normal end (synchronous)
// the browser that is open now: on Ctrl+C, a failure or the time limit it is closed the normal way first
// (Browser.close, lib/cdp.mjs), then everything else is stopped on the way out. A second Ctrl+C leaves at once.
let openBrowser = null;
let leaving = false;
async function closeBrowser(b) {
  await b.close();
  stop(b.pid); // its watcher (the browser itself is gone already, or was stopped by its process id)
  if (openBrowser === b) openBrowser = null;
}
async function leave(code) {
  if (leaving) process.exit(code);
  leaving = true;
  if (openBrowser) await closeBrowser(openBrowser).catch(() => {});
  process.exit(code);
}
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(sig, () => {
    console.error(`\n${sig}: stopping what this script started`);
    leave(130);
  });
}
process.on('uncaughtException', (e) => {
  console.error(e);
  leave(1);
});
process.on('unhandledRejection', (e) => {
  console.error(e);
  leave(1);
});
setTimeout(() => {
  console.error(`time limit (${LIMIT} ms): stopping`);
  leave(2);
}, LIMIT).unref();

// ── the throwaway server ──
const req = (method, p, body) =>
  new Promise((resolve, reject) => {
    const data = body ? Buffer.from(JSON.stringify(body)) : null;
    const r = http.request({ host: '127.0.0.1', port: PORT, path: p, method, headers: data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {} }, (res) => {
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
    r.setTimeout(5000, () => r.destroy(new Error('timeout')));
    r.end(data || undefined);
  });
const portAnswers = () =>
  req('GET', '/api/config').then(
    () => true,
    () => false,
  );

async function startServer(root, world) {
  const ws = path.join(world, 'project');
  fs.mkdirSync(ws, { recursive: true });
  fs.writeFileSync(path.join(ws, 'README.md'), '# demo\n');
  const F = fs.existsSync(path.join(root, 'scripts', 'fixtures')) ? path.join(root, 'scripts', 'fixtures') : path.join(HERE, 'scripts', 'fixtures');
  const env = {
    ...process.env,
    PORT: String(PORT),
    CRUNCH_PROVIDER: 'mock',
    CRUNCH_WORKSPACE: ws,
    CRUNCH_DATA_DIR: path.join(world, 'data'),
    CRUNCH_MOCK_SPEED: '4',
    CRUNCH_AUTO_APPROVE: '',
    CRUNCH_USAGE_AUTO: 'off',
    CRUNCH_CLAUDE_BIN: path.join(F, 'fake-claude.mjs'),
    CRUNCH_CODEX_BIN: path.join(F, 'fake-codex.mjs'),
    CRUNCH_GROK_BIN: path.join(F, 'fake-acp.mjs'),
    CRUNCH_GEMINI_BIN: path.join(F, 'fake-acp.mjs'),
    GEMINI_API_KEY: 'fake-gemini-key',
    FAKE_ACP_SIGNIN: '1',
  };
  const group = process.platform !== 'win32';
  const server = spawn(process.execPath, [path.join(root, 'server', 'index.js')], { cwd: root, env, stdio: 'ignore', detached: group, windowsHide: true });
  track(server.pid, 'server', group);
  let exited = null;
  server.on('exit', (code) => (exited = code));
  for (let i = 0; i < 120 && !(await portAnswers()); i++) {
    if (exited !== null) throw new Error(`the server stopped while starting (exit ${exited})`);
    await sleep(250);
  }
  if (!(await portAnswers())) throw new Error('the server did not answer');
  for (let i = 0; i < 80; i++) {
    const hx = (await req('GET', '/api/harnesses')).harnesses || [];
    if (hx.length && hx.every((h) => h.checkedAt && !h.checking)) break;
    await sleep(250);
  }
  return { pid: server.pid, ws };
}

// ── measuring ──
const metrics = async (page) => {
  const r = await page.send('Performance.getMetrics');
  if (r.error) throw new Error(r.error.message);
  const m = {};
  for (const x of r.result.metrics) m[x.name] = x.value;
  return m;
};
const COUNTERS = `new Promise((done) => {
  const P = WebGLRenderingContext.prototype;
  const ti = P.texImage2D, da = P.drawArrays;
  let up = 0, dr = 0, raf = 0, on = true;
  P.texImage2D = function (...x) { up++; return ti.apply(this, x); };
  P.drawArrays = function (...x) { dr++; return da.apply(this, x); };
  const tick = () => { if (!on) return; raf++; requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
  setTimeout(() => { on = false; P.texImage2D = ti; P.drawArrays = da; done({ upload: up / 2, glDraw: dr / 2, raf: raf / 2 }); }, 2000);
})`;

function makeRun(label, ws, browser, rows) {
  const out = path.join(OUT, label);
  fs.mkdirSync(out, { recursive: true });
  const phone = () => browser.page({ width: 390, height: 844, mobile: true, userAgent: IPHONE });
  const desk = () => browser.page({ width: 1440, height: 900 });
  const newSession = async (title, extra = {}) => {
    const s = await req('POST', '/api/sessions', { workspace: ws, ...extra });
    if (title) await req('PATCH', `/api/sessions/${s.id}`, { title });
    return s;
  };
  const shot = (page, name) => page.shot(path.join(out, `${name}.png`));
  const send = (page, text) => page.eval(`(() => { const i = document.getElementById('input'); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new Event('input', { bubbles: true })); document.getElementById('btn-send').click(); return true; })()`);
  const tapJs = (i) => `(() => { const c = document.getElementById('arena'); const r = c.getBoundingClientRect(); const x = r.left + r.width * (0.3 + 0.4 * Math.abs(Math.sin(${i} * 1.7))); const y = r.top + r.height * (0.35 + 0.3 * Math.abs(Math.cos(${i} * 1.3))); c.dispatchEvent(new PointerEvent('pointerdown', { clientX: x, clientY: y, bubbles: true, pointerId: 1, isPrimary: true })); c.dispatchEvent(new PointerEvent('pointerup', { clientX: x, clientY: y, bubbles: true, pointerId: 1 })); return true; })()`;
  const phaseOf = (page) => page.eval(`document.getElementById('phase') ? document.getElementById('phase').textContent : ''`);
  const waitPhase = async (page, re, ms = 30000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const p = await phaseOf(page);
      if (re.test(p)) return p;
      await sleep(200);
    }
    throw new Error(`the phase never matched ${re} (now: ${await phaseOf(page)})`);
  };
  const open = async (mk, sessionId, query = '') => {
    const page = await mk();
    await page.go(`${BASE}/${query}#${sessionId}`);
    return page;
  };
  const close = async (page) => {
    if (page.errors.length) console.log(`  page errors: ${JSON.stringify(page.errors)}`);
    await page.send('Page.close').catch(() => {});
    page.close();
  };
  // the window: metrics per second while `during` runs (or nothing happens), then the counters and a screenshot
  async function measure(page, name, during = null) {
    await page.send('Performance.enable', { timeDomain: 'timeTicks' });
    const a = await metrics(page);
    const t0 = Date.now();
    if (during) await during(t0 + WINDOW);
    const left = t0 + WINDOW - Date.now();
    if (left > 0) await sleep(left);
    const b = await metrics(page);
    const secs = (Date.now() - t0) / 1000;
    const d = (k) => (b[k] || 0) - (a[k] || 0);
    const row = {
      version: label,
      name,
      task: +((d('TaskDuration') / secs) * 100).toFixed(1),
      script: +((d('ScriptDuration') / secs) * 100).toFixed(1),
      layout: +(d('LayoutCount') / secs).toFixed(1),
      style: +(d('RecalcStyleCount') / secs).toFixed(1),
      ...(await page.eval(COUNTERS)),
      phase: await phaseOf(page),
    };
    await shot(page, name);
    rows.push(row);
    fs.appendFileSync(path.join(OUT, 'results.jsonl'), `${JSON.stringify(row)}\n`);
    console.log(`  ${name.padEnd(18)} task ${String(row.task).padStart(5)}%  script ${String(row.script).padStart(5)}%  layout ${String(row.layout).padStart(5)}/s  style ${String(row.style).padStart(5)}/s  upload ${String(row.upload).padStart(4)}/s  frames ${String(row.raf).padStart(4)}/s  (${row.phase})`);
    return row;
  }
  const note = (name, value) => {
    const row = { version: label, name, ...value };
    rows.push(row);
    fs.appendFileSync(path.join(OUT, 'results.jsonl'), `${JSON.stringify(row)}\n`);
    console.log(`  ${name.padEnd(18)} ${JSON.stringify(value)}`);
  };

  return {
    async 'idle-desk'() {
      const s = await newSession('IDLE');
      const page = await open(desk, s.id);
      await sleep(6000);
      await measure(page, 'idle-desk');
      await close(page);
    },
    async 'idle-phone'() {
      const s = await newSession('IDLE');
      const page = await open(phone, s.id);
      await sleep(6000);
      await measure(page, 'idle-phone');
      await page.eval(`document.getElementById('m-open-side').click()`);
      await sleep(2500);
      await measure(page, 'idle-phone-arena');
      await close(page);
    },
    // a long command on the phone, watched from the LOG page; then back to the ARENA page
    async 'turn-phone'() {
      const s = await newSession('TURN', { modelRef: 'claude-code/default', permission: 'full' });
      const page = await open(phone, s.id);
      await sleep(4000);
      await send(page, 'long spell [hidden-think:800] [slow-tool:45000]');
      await waitPhase(page, /TOOL/);
      await sleep(2500);
      await measure(page, 'turn-phone');
      // back to the ARENA page (the ▶ button, a smooth scroll). While the pages scroll, every frame starts with a
      // scroll event. sameFrame: the first texImage2D after the scroll event that first has the arena in the window
      // comes before the next scroll event (the arena is current on the first frame it shows). firstUploadMs: the
      // time between them (how long that frame's drawing took before the upload).
      const back = page.eval(`new Promise((done) => {
        const P = WebGLRenderingContext.prototype, ti = P.texImage2D, ups = [], scrolls = [];
        P.texImage2D = function (...x) { ups.push(performance.now()); return ti.apply(this, x); };
        const pager = document.getElementById('m-pager'), c = document.getElementById('arena');
        let inView = null;
        const onScroll = () => {
          scrolls.push(performance.now());
          if (inView != null) return;
          const r = c.getBoundingClientRect();
          if (r.right > 0 && r.left < innerWidth) inView = performance.now();
        };
        pager.addEventListener('scroll', onScroll, { passive: true });
        document.getElementById('m-open-side').click();
        setTimeout(() => {
          pager.removeEventListener('scroll', onScroll);
          P.texImage2D = ti;
          const first = inView == null ? undefined : ups.find((t) => t >= inView);
          const next = inView == null ? undefined : scrolls.find((t) => t > inView);
          done({ sameFrame: first != null && (next == null || first < next), firstUploadMs: first == null ? null : +(first - inView).toFixed(1), uploadsFirstSecond: inView == null ? 0 : ups.filter((t) => t >= inView && t < inView + 1000).length });
        }, 1500);
      })`);
      await sleep(120);
      await shot(page, 'turn-phone-back-120ms');
      await sleep(600);
      await shot(page, 'turn-phone-back-720ms');
      note('turn-phone-back', await back);
      await measure(page, 'turn-phone-arena');
      await close(page);
    },
    // a long command (full access: no BOSS): the tool scene with the needle ring
    async 'tool-desk'() {
      const s = await newSession('TOOL', { modelRef: 'claude-code/default', permission: 'full' });
      const page = await open(desk, s.id);
      await sleep(4000);
      await send(page, 'long spell [hidden-think:800] [slow-tool:30000]');
      await waitPhase(page, /TOOL/);
      await sleep(2500);
      await measure(page, 'tool-desk');
      await close(page);
    },
    // hidden thinking (the think scene counts its own seconds)
    async 'think-desk'() {
      const s = await newSession('THINK', { modelRef: 'claude-code/default', permission: 'full' });
      const page = await open(desk, s.id);
      await sleep(4000);
      await send(page, 'think [hidden-think:40000]');
      await sleep(7000);
      await measure(page, 'think-desk');
      await close(page);
    },
    // text, then a long pause before the tool call: the WAITING box
    async 'wait-desk'() {
      const s = await newSession('WAIT', { modelRef: 'claude-code/default', permission: 'full' });
      const page = await open(desk, s.id);
      await sleep(4000);
      await send(page, 'pause [slow-tooluse:40000]');
      await sleep(12000);
      await measure(page, 'wait-desk');
      await close(page);
    },
    // a finished turn: RESULT, after its entrance has played
    async 'result-desk'() {
      const s = await newSession('RESULT', { modelRef: 'claude-code/default', permission: 'full' });
      const page = await open(desk, s.id);
      await sleep(4000);
      await send(page, 'quick one');
      await waitPhase(page, /RESULT/, 40000);
      await sleep(9000);
      await measure(page, 'result-desk');
      await close(page);
    },
    // a TAP RUSH on the idle arena (phone, ARENA page): taps 70 ms apart through the whole window
    async 'taps-phone'() {
      const s = await newSession('TAPS');
      const page = await open(phone, s.id);
      await sleep(4000);
      await page.eval(`document.getElementById('m-open-side').click()`);
      await sleep(1500);
      let i = 0;
      await measure(page, 'taps-phone', async (end) => {
        while (Date.now() < end - 100) {
          await page.eval(tapJs(++i));
          if (i === 30) await shot(page, 'taps-phone-30');
          await sleep(70);
        }
      });
      await close(page);
    },
    // the BOSS card (?boss=chain)
    async 'boss-desk'() {
      const s = await newSession('BOSS');
      const page = await open(desk, s.id, '?boss=chain');
      await sleep(5000);
      await measure(page, 'boss-desk');
      await close(page);
    },
    // on the calm idle screen: a tap is drawn on the next frame; a colour stage change alone is drawn without sending
    async react() {
      const s = await newSession('REACT');
      const page = await open(desk, s.id);
      await sleep(6000);
      const r = await page.eval(`new Promise((done) => {
        const P = WebGLRenderingContext.prototype, ti = P.texImage2D, da = P.drawArrays;
        const ups = [], draws = [], out = {};
        P.texImage2D = function (...x) { ups.push(performance.now()); return ti.apply(this, x); };
        P.drawArrays = function (...x) { draws.push(performance.now()); return da.apply(this, x); };
        const c = document.getElementById('arena');
        const tap = () => { const b = c.getBoundingClientRect(); const o = { clientX: b.left + b.width / 2, clientY: b.top + b.height / 2, bubbles: true, pointerId: 1 }; c.dispatchEvent(new PointerEvent('pointerdown', { ...o, isPrimary: true })); c.dispatchEvent(new PointerEvent('pointerup', o)); };
        tap(); // the first tap starts the audio (slow); measured is a later one, on a calm screen again
        setTimeout(() => {
          tap();
          const t0 = performance.now();
          setTimeout(() => {
            out.tapToUploadMs = +((ups.find((x) => x >= t0) ?? NaN) - t0).toFixed(1);
            const n0 = ups.length;
            setTimeout(() => {
              out.uploadsPerSecAfterTap = (ups.length - n0) * 2;
              // calm again: right after a frame was sent, change only the colour stage (as heat.js does). The next
              // frame is one of the calm frames in between: it should draw the monitor without sending.
              setTimeout(() => {
                const n1 = ups.length;
                const poll = setInterval(() => {
                  if (ups.length === n1) return;
                  clearInterval(poll);
                  const u0 = ups.length, d0 = draws.length;
                  document.documentElement.dataset.tier = '2';
                  requestAnimationFrame(() => setTimeout(() => {
                    out.stageChangeNextFrame = { uploads: ups.length - u0, draws: draws.length - d0 };
                    P.texImage2D = ti; P.drawArrays = da;
                    done(out);
                  }, 0));
                }, 1);
              }, 4000);
            }, 500);
          }, 100);
        }, 5025);
      })`);
      note('react', r);
      await close(page);
    },
    // a CPU profile of the idle screens (5 s each): self time by function, top 25
    async profile() {
      const s = await newSession('IDLE');
      for (const [nm, mk] of [['desk', desk], ['phone', phone]]) {
        const page = await open(mk, s.id);
        await sleep(6000);
        await page.send('Profiler.enable');
        await page.send('Profiler.setSamplingInterval', { interval: 200 });
        await page.send('Profiler.start');
        await sleep(5000);
        const prof = (await page.send('Profiler.stop')).result.profile;
        const byId = new Map(prof.nodes.map((n) => [n.id, n]));
        const self = new Map();
        let total = 0;
        prof.samples.forEach((id, i) => {
          const dt = prof.timeDeltas[i] || 0;
          const cf = byId.get(id).callFrame;
          const key = `${cf.functionName || '(anonymous)'} ${cf.url ? cf.url.split('/').pop() : ''}:${cf.lineNumber + 1}`;
          self.set(key, (self.get(key) || 0) + dt);
          total += dt;
        });
        const text = [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, 25).map(([k, v]) => `${((v / total) * 100).toFixed(1).padStart(5)}%  ${k}`).join('\n');
        fs.writeFileSync(path.join(out, `profile-idle-${nm}.txt`), `${text}\n`);
        console.log(`  profile-idle-${nm}\n${text}`);
        await close(page);
      }
    },
    // the CSS animations running on the idle desktop page
    async anims() {
      const s = await newSession('IDLE');
      const page = await open(desk, s.id);
      await sleep(6000);
      const list = await page.eval(`document.getAnimations().filter((a) => a.playState === 'running').map((a) => { const e = a.effect && a.effect.target; const kf = a.effect && a.effect.getKeyframes ? Object.keys(a.effect.getKeyframes()[0] || {}).filter((k) => !['offset', 'easing', 'composite', 'computedOffset'].includes(k)) : []; return (a.animationName || a.constructor.name) + ' ' + (e ? (e.id ? '#' + e.id : '') + '.' + String(e.className).split(' ').slice(0, 2).join('.') : '') + ' [' + kf.join(',') + ']'; })`);
      note('anims', { running: list });
      await close(page);
    },
  };
}

// one copy: its own server and browser, every screen asked for, then both stopped
async function runVersion(label, root) {
  for (const f of ['server/index.js', 'web/index.html']) if (!fs.existsSync(path.join(root, f))) throw new Error(`${root} has no ${f}`);
  if (await portAnswers()) throw new Error(`port ${PORT} already answers: not starting (choose another with --port)`);
  console.log(`\n${label}: ${root}`);
  // the server's data folder and the project folder, both removed at the end (the browser uses one of the kept
  // profile folders, lib/cdp.mjs)
  const world = fs.mkdtempSync(path.join(OUT, `world-${label}-`));
  dirs.add(world);
  const rows = [];
  let browser = null;
  let server = null;
  try {
    server = await startServer(root, world);
    browser = await launchBrowser({ group: true });
    if (!browser) throw new Error('no Chrome / Edge / Chromium found (set CHROME_PATH)');
    openBrowser = browser;
    track(browser.pid, `browser (${browser.kind})`, process.platform !== 'win32');
    const run = makeRun(label, server.ws, browser, rows);
    for (const name of ONLY) {
      if (!run[name]) throw new Error(`unknown screen: ${name} (known: ${Object.keys(run).join(', ')})`);
      await run[name]();
    }
  } finally {
    if (browser) await closeBrowser(browser);
    if (server) await stopAndWait(server.pid);
    await removeDir(world);
  }
  return rows;
}

if (PORT === 3939) {
  console.error('port 3939 is the server in daily use: measure on another port (--port 3943)');
  process.exit(3);
}
fs.mkdirSync(OUT, { recursive: true });
console.log(`results: ${OUT}  ·  window ${WINDOW} ms  ·  port ${PORT}  ·  screens: ${ONLY.join(', ')}`);
const before = BASE_ROOT ? await runVersion('before', BASE_ROOT) : null;
const after = await runVersion(BASE_ROOT ? 'after' : 'now', ROOT);
if (before) {
  const key = (r) => r.name;
  const old = new Map(before.filter((r) => r.task != null).map((r) => [key(r), r]));
  console.log('\n                     task %          layout /s       upload /s');
  for (const r of after.filter((x) => x.task != null)) {
    const b = old.get(key(r));
    if (!b) continue;
    const col = (x, y) => `${String(x).padStart(6)} → ${String(y).padEnd(6)}`;
    console.log(`  ${r.name.padEnd(18)} ${col(b.task, r.task)}  ${col(b.layout, r.layout)}  ${col(b.upload, r.upload)}`);
  }
}
console.log(`\nresults: ${path.join(OUT, 'results.jsonl')}`);
