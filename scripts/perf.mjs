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
// Joining a long turn at work (--only join, or one of them): a session with --past finished turns and one running
// turn, each of --steps steps shaped like a real long turn (the fake CLI's [long-turn:n], about 2000 events and
// 800 KB per turn at 250 steps), the running one ending in a long Bash ([hold-tool:ms]). A page open on another
// session switches to it (location.hash), --repeats times (back to the other session in between). Times from the
// switch: sessionLoaded (the session's JSON read), userLine (the old turns and the running turn's YOU line drawn),
// userFrame (the frame that shows them), streamFirst (the first bytes of the turn's events), liveBytes (every event
// before stream.live received), liveHandled (all of them handled), liveFrame (the frame that shows the newest
// state). Also: long tasks, layouts, wireKB (net screens: the bytes the server sent through the slow link during
// the switch), and a check that the newest tool row and the TOOL phase are on screen at liveFrame. Then one more
// switch under a CPU profile (self time, and the time inside each of the page's functions).
//   join-desk · join-desk-net · join-phone · join-phone-net · join-phone-slow
//   net: the page goes through a slow link this script runs in front of the server (port --slow-port, default
//   --port + 1): 10 Mbit/s down shared by every connection, 5 up, 50 ms each way, counted on the bytes on the wire
//   (gzip included; Chrome's own network throttling counts them after gzip is undone). slow: net and the CPU 4×
//   slower (Emulation.setCPUThrottlingRate: a phone's CPU)
//   options: --steps 250 · --past 3 · --repeats 3 · PERF_LOADED=1 lists what the page loaded during each switch
// The fake Claude CLI is this repository's for both copies (--base), so both get the same turns.
//
// The browser it starts is closed the normal way (CDP Browser.close; after 5 s, by its process id with its child
// processes, lib/cdp.mjs), and the server is stopped by the process id it remembered when it started it (with its
// child processes): at the end, when a step fails, on Ctrl+C and after the time limit (PERF_LIMIT ms, 20 min). If
// this script itself is killed from outside, a small watcher process next to each of them stops it. The server's
// data folder is made inside the output folder and removed at the end. The browser uses one of the profile folders
// that are kept and used again (<data folder>/browser-profiles, lib/cdp.mjs). It refuses to start when the port
// already answers (a server that is not its own) and refuses port 3939.
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { launchBrowser } from './lib/cdp.mjs';
import { keeper, request, portAnswers as portAnswersAt, startServer as startTestServer } from './lib/testserver.mjs';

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
// the slow link in front of the server (join-…-net, join-phone-slow)
const SLOW_PORT = Number(opt('slow-port', PORT + 1));
const SLOW = `http://127.0.0.1:${SLOW_PORT}`;
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const GROUPS = {
  idle: ['idle-desk', 'idle-phone'],
  all: ['idle-desk', 'idle-phone', 'turn-phone', 'tool-desk', 'think-desk', 'wait-desk', 'result-desk', 'taps-phone', 'boss-desk'],
  join: ['join-desk', 'join-desk-net', 'join-phone', 'join-phone-net', 'join-phone-slow'],
};
const KNOWN = [...GROUPS.all, ...GROUPS.join, 'react', 'profile', 'anims'];
const LONG_STEPS = Number(opt('steps', 250));
const LONG_PAST = Number(opt('past', 3));
const REPEATS = Number(opt('repeats', 3));
const ONLY = opt('only', 'idle')
  .split(',')
  .flatMap((s) => GROUPS[s] || [s])
  .filter(Boolean);
const unknown = ONLY.filter((s) => !KNOWN.includes(s));
if (unknown.length) {
  console.error(`unknown screen: ${unknown.join(', ')} (known: ${KNOWN.join(', ')}, or idle / all)`);
  process.exit(3);
}

// ── what this script started, and stopping it (by the remembered process ids, lib/testserver.mjs) ──
const { track, stop, stopAndWait, removeDir, dirs } = keeper();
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

// ── the throwaway server (lib/testserver.mjs) ──
const req = (method, p, body) => request(PORT, method, p, body);
const portAnswers = () => portAnswersAt(PORT);
const startServer = (root, world) =>
  startTestServer({ root, world, port: PORT, keep: { track }, fallbackFixtures: path.join(HERE, 'scripts', 'fixtures'), env: { CRUNCH_CLAUDE_BIN: path.join(HERE, 'scripts', 'fixtures', 'fake-claude.mjs'), CRUNCH_ALLOWED_HOSTS: `127.0.0.1:${SLOW_PORT}` } });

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

// Joining a running turn, measured inside the page (window.__join): fetch is wrapped to see when the session's JSON
// is read and when the turn's events come (the chunk that holds stream.live); a MutationObserver sees the running
// turn's lines drawn; "…Frame" is the end of the next frame (requestAnimationFrame, then a message: after paint).
// __join.start(id) switches by location.hash (main.js hashchange → focusSession).
const JOIN_PROBE = `(() => {
  if (window.__join) return true;
  const J = { t0: 0, on: false, marks: {}, bytes: 0, chunks: 0, long: [], frames: 0, check: null };
  const now = () => +(performance.now() - J.t0).toFixed(1);
  const mark = (k) => { if (J.on && J.marks[k] == null) J.marks[k] = now(); };
  const tr = document.getElementById('transcript');
  const afterFrame = (k, then) => requestAnimationFrame(() => { const ch = new MessageChannel(); ch.port1.onmessage = () => { mark(k); if (then) then(); }; ch.port2.postMessage(0); });
  const look = () => {
    const rows = tr.querySelectorAll('.msg.ai.live details.tool');
    const last = rows[rows.length - 1];
    const ph = document.getElementById('phase');
    J.check = { phase: ph ? ph.textContent : '', newestRow: !!(last && last.classList.contains('casting') && /npm test/.test(last.textContent)), gap: Math.round(tr.scrollHeight - tr.scrollTop - tr.clientHeight), nodes: tr.getElementsByTagName('*').length };
  };
  const of = window.fetch;
  window.fetch = async function (url, init) {
    const u = String(url);
    const res = await of.call(this, url, init);
    if (!J.on) return res;
    if (/^\\/api\\/sessions\\/[a-f0-9]+\\?last=/.test(u)) {
      mark('sessionHead');
      const j = res.json.bind(res);
      res.json = async () => { const v = await j(); mark('sessionLoaded'); J.sessionKB = Math.round(JSON.stringify(v).length / 1024); return v; };
      return res;
    }
    if (/^\\/api\\/sessions\\/[a-f0-9]+\\/stream\\?/.test(u) && res.body) {
      mark('streamHead');
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let tail = '';
      const body = new ReadableStream({
        async pull(ctl) {
          const { value, done } = await reader.read();
          if (done) return ctl.close();
          J.bytes += value.length;
          J.chunks++;
          mark('streamFirst');
          const text = tail + dec.decode(value, { stream: true });
          tail = text.slice(-64);
          if (J.on && J.marks.liveBytes == null && text.includes('"type":"stream.live"')) {
            mark('liveBytes');
            J.liveKB = Math.round(J.bytes / 1024);
            // runs after the page has handled this chunk (its reader resolves in a microtask)
            setTimeout(() => { mark('liveHandled'); afterFrame('liveFrame', look); }, 0);
          }
          ctl.enqueue(value);
        },
        cancel(r) { return reader.cancel(r); },
      });
      return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
    }
    return res;
  };
  try { new PerformanceObserver((list) => { if (J.on) for (const e of list.getEntries()) J.long.push(+e.duration.toFixed(0)); }).observe({ type: 'longtask' }); } catch {}
  new MutationObserver(() => {
    if (!J.on || J.marks.userLine != null || J.marks.sessionLoaded == null) return;
    if (tr.querySelector('.msg.ai.live')) { mark('userLine'); afterFrame('userFrame'); }
  }).observe(tr, { childList: true });
  const tick = () => { if (J.on) J.frames++; requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
  window.__join = {
    start(id) { Object.assign(J, { t0: performance.now(), on: true, marks: {}, bytes: 0, chunks: 0, long: [], frames: 0, check: null }); location.hash = id; },
    stop() { J.on = false; },
    state() { return { marks: J.marks, bytes: J.bytes, chunks: J.chunks, long: J.long, frames: J.frames, check: J.check, sessionKB: J.sessionKB, liveKB: J.liveKB }; },
    // what the page loaded since the switch: path, KB on the wire (transferSize; 0 from the cache)
    loaded() { return performance.getEntriesByType('resource').filter((x) => x.startTime >= J.t0).map((x) => [x.name.replace(location.origin, '').slice(0, 60), Math.round(x.transferSize / 1024), Math.round(x.decodedBodySize / 1024)]); },
  };
  return true;
})()`;
const JOIN_MARKS = ['sessionLoaded', 'userLine', 'userFrame', 'streamFirst', 'liveBytes', 'liveHandled', 'liveFrame'];
const median = (xs) => {
  const v = xs.filter((x) => x != null).sort((a, b) => a - b);
  return v.length ? v[Math.floor(v.length / 2)] : null;
};

// a CPU profile → text: self time by function (top n), then the time inside each of the page's own functions
// (web/js: counted once per sample, however deep in the stack)
function profileText(prof, n = 25) {
  const byId = new Map(prof.nodes.map((x) => [x.id, x]));
  const parent = new Map();
  for (const x of prof.nodes) for (const c of x.children || []) parent.set(c, x.id);
  const key = (cf) => `${cf.functionName || '(anonymous)'} ${cf.url ? cf.url.split('/').pop().split('?')[0] : ''}:${cf.lineNumber + 1}`;
  const self = new Map();
  const inside = new Map();
  let total = 0;
  prof.samples.forEach((id, i) => {
    const dt = prof.timeDeltas[i] || 0;
    const k = key(byId.get(id).callFrame);
    if (k.startsWith('(idle)')) return;
    total += dt;
    self.set(k, (self.get(k) || 0) + dt);
    const seen = new Set();
    for (let p = id; p != null; p = parent.get(p)) {
      const cf = byId.get(p).callFrame;
      if (!/\/js\/[^/]+\.js(\?|$)/.test(cf.url || '')) continue;
      const kk = key(cf);
      if (seen.has(kk)) continue;
      seen.add(kk);
      inside.set(kk, (inside.get(kk) || 0) + dt);
    }
  });
  const ms = (v) => `${(v / 1000).toFixed(0).padStart(6)} ms`;
  const top = (m) =>
    [...m.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, n)
      .map(([k, v]) => `${ms(v)} ${((v / total) * 100).toFixed(1).padStart(5)}%  ${k}`)
      .join('\n');
  return `busy ${ms(total)} (idle not counted)\nself time:\n${top(self)}\ninside the page's own functions:\n${top(inside)}\n`;
}

let slowNow = null; // the slow link of the copy being measured
// A slow link in front of the server, at the TCP level (as a phone over Tailscale has it): the bytes on the wire,
// compressed or not, go through one downlink of `down` bit/s (and `up` bit/s the other way) and arrive `latency` ms
// later. The connections with bytes waiting take turns, 16 KB each (as TCP connections share a link), so a big file
// does not hold up a small answer. Chrome's own Network.emulateNetworkConditions counts the bytes after gzip is
// undone, so it cannot show what compression saves. → the net.Server (close it at the end)
function slowLink(listen, target, { down = 10e6, up = 5e6, latency = 50 } = {}) {
  // one direction: pipe(to) → { put(buf), end() } for one connection
  const END = Symbol('end');
  const lane = (rate) => {
    const waiting = []; // the pipes with pieces to send, in turn
    let freeAt = 0; // when the link has sent everything handed to it so far
    let timer = null;
    // a pipe's pieces arrive in their order, each at its time (one timer per pipe: timers of different lengths
    // may fire out of order)
    const deliver = (p) => {
      p.timer = null;
      const now = performance.now();
      while (p.out.length && p.out[0][0] <= now + 0.5) {
        const piece = p.out.shift()[1];
        if (piece === END) p.to.end();
        else if (!p.to.destroyed) p.to.write(piece);
      }
      if (p.out.length) p.timer = setTimeout(() => deliver(p), Math.max(1, p.out[0][0] - now));
    };
    const arrive = (p, at, piece) => {
      p.out.push([at, piece]);
      p.lastAt = at;
      if (!p.timer) p.timer = setTimeout(() => deliver(p), Math.max(0, at - performance.now()));
    };
    const pump = () => {
      timer = null;
      const now = performance.now();
      while (waiting.length) {
        if (freeAt > now + 1) {
          timer = setTimeout(pump, freeAt - now);
          return;
        }
        const p = waiting.shift();
        const piece = p.pieces.shift();
        freeAt = Math.max(freeAt, now) + (piece.length * 8000) / rate;
        arrive(p, freeAt + latency, piece);
        if (p.pieces.length) waiting.push(p);
        else {
          p.queued = false;
          if (p.ended) arrive(p, p.lastAt + 1, END);
        }
      }
    };
    return (to) => {
      const p = { to, pieces: [], out: [], queued: false, ended: false, lastAt: 0, timer: null };
      return {
        put(buf) {
          for (let i = 0; i < buf.length; i += 16384) p.pieces.push(buf.subarray(i, i + 16384));
          if (!p.queued) {
            p.queued = true;
            waiting.push(p);
          }
          if (!timer) pump();
        },
        // an end goes through after the bytes still on the way
        end() {
          p.ended = true;
          if (!p.queued) arrive(p, Math.max(performance.now(), p.lastAt) + 1, END);
        },
      };
    };
  };
  const downLane = lane(down);
  const upLane = lane(up);
  const server = net.createServer((client) => {
    const srv = net.connect(target, '127.0.0.1');
    const toClient = downLane(client);
    const toServer = upLane(srv);
    client.on('data', (d) => toServer.put(d));
    srv.on('data', (d) => {
      server.bytesDown += d.length;
      toClient.put(d);
    });
    srv.on('end', () => toClient.end());
    client.on('end', () => toServer.end());
    const gone = () => {
      client.destroy();
      srv.destroy();
    };
    client.on('error', gone);
    srv.on('error', gone);
    client.on('close', () => srv.destroy());
  });
  server.bytesDown = 0; // every byte the server sent through the link
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(listen, '127.0.0.1', () => resolve(server));
  });
}

// a session's turn events from the server (SSE from 0) up to stream.live → { events, bytes, byType, has(fn) }
function backlogOf(id, until = null) {
  return new Promise((resolve, reject) => {
    const r = http.get({ host: '127.0.0.1', port: PORT, path: `/api/sessions/${id}/stream?from=0` }, (res) => {
      let buf = '';
      let bytes = 0;
      const byType = {};
      let events = 0;
      let hit = false;
      const all = [];
      // the bytes as they are on the wire: gunzip when the server compressed them
      const body = /gzip/.test(res.headers['content-encoding'] || '') ? res.pipe(zlib.createGunzip()) : res;
      body.setEncoding('utf8');
      body.on('data', (c) => {
        buf += c;
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const raw = buf.slice(0, i);
          buf = buf.slice(i + 2);
          if (!raw.startsWith('data:')) continue;
          const ev = JSON.parse(raw.slice(5));
          if (ev.type === 'stream.live' || ev.type === 'stream.idle') {
            res.destroy();
            return resolve({ events, bytes, gzBytes: zlib.gzipSync(all.join('')).length, byType, hit, idle: ev.type === 'stream.idle' });
          }
          all.push(`${raw}\n\n`);
          events++;
          bytes += raw.length + 2;
          byType[ev.type] = (byType[ev.type] || 0) + 1;
          if (until && until(ev)) hit = true;
        }
      });
      res.on('error', reject);
    });
    r.on('error', reject);
    r.setTimeout(30000, () => r.destroy(new Error('stream timeout')));
  });
}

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
  // slow: through the slow link (slowLink)
  const open = async (mk, sessionId, query = '', { slow = false } = {}) => {
    const page = await mk();
    await page.go(`${slow ? SLOW : BASE}/${query}#${sessionId}`);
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

  // ── joining a long turn at work ──
  // the session, made once per copy: LONG_PAST finished long turns, then one running (its last tool runs 30 min)
  let longId = null;
  async function longSession() {
    if (longId) return longId;
    const s = await newSession('LONG', { modelRef: 'claude-code/default', permission: 'full' });
    const turn = async (text) => {
      const r = await req('POST', `/api/sessions/${s.id}/turn`, { content: text, display: { text, info: { power: 10, mult: 1, lines: 1 } } });
      if (!r || !r.turnId) throw new Error(`the turn did not start: ${JSON.stringify(r).slice(0, 200)}`);
    };
    const until = async (ok, what, ms = 180000) => {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        if (await ok()) return;
        await sleep(300);
      }
      throw new Error(`timed out: ${what}`);
    };
    for (let k = 0; k < LONG_PAST; k++) {
      await turn(`past turn ${k + 1} [long-turn:${LONG_STEPS}:1]`);
      await until(async () => !(await req('GET', `/api/sessions/${s.id}?last=1`)).run, `past turn ${k + 1}`);
    }
    await turn(`the turn at work [long-turn:${LONG_STEPS}:1] [hold-tool:1800000]`);
    let back = null;
    await until(async () => (back = await backlogOf(s.id, (ev) => ev.type === 'tool.call' && ev.id === 'toolu_hold')).hit, 'the running turn reaching its long tool');
    const detail = await req('GET', `/api/sessions/${s.id}?last=6`);
    const top = Object.entries(back.byType).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, v]) => `${k} ${v}`).join(', ');
    const dj = JSON.stringify(detail);
    note('join-setup', { past: LONG_PAST, steps: LONG_STEPS, sessionKB: Math.round(dj.length / 1024), sessionGzKB: Math.round(zlib.gzipSync(dj).length / 1024), backlogEvents: back.events, backlogKB: Math.round(back.bytes / 1024), backlogGzKB: Math.round(back.gzBytes / 1024), top });
    longId = s.id;
    return longId;
  }

  // one screen: a page on another session switches to the long one REPEATS times, then once more under a profile
  async function join(name, mk, { net = false, cpu = 1 } = {}) {
    const id = await longSession();
    const idle = await newSession('IDLE');
    const page = await open(mk, idle.id, '', { slow: net });
    // the page is ready when its session bar has the long session (the feed came) and the idle one is drawn
    const ready = Date.now() + 90000;
    while (Date.now() < ready && !(await page.eval(`!!document.querySelector('.stab[data-id="${id}"]') && document.readyState === 'complete'`).catch(() => false))) await sleep(250);
    await sleep(3000);
    await page.eval(JOIN_PROBE);
    if (cpu > 1) await page.send('Emulation.setCPUThrottlingRate', { rate: cpu });
    await page.send('Performance.enable', { timeDomain: 'timeTicks' });
    const once = async (shotName = null) => {
      const a = await metrics(page);
      const down0 = net && slowNow ? slowNow.bytesDown : null;
      await page.eval(`__join.start(${JSON.stringify(id)})`);
      const end = Date.now() + 120000;
      let st = null;
      while (Date.now() < end) {
        st = await page.eval('__join.state()');
        if (st.marks.liveFrame != null && st.check) break;
        await sleep(50);
      }
      if (!st || st.marks.liveFrame == null) {
        await shot(page, `${name}-failed`).catch(() => {});
        const where = await page.eval(`({ href: location.href, ready: document.readyState, phase: (document.getElementById('phase') || {}).textContent })`).catch((e) => e.message);
        throw new Error(`${name}: the newest state never came (${JSON.stringify(st && st.marks)}) ${JSON.stringify(where)} waiting for: ${JSON.stringify(page.pending())} errors: ${JSON.stringify(page.errors)}`);
      }
      const wireKB = down0 == null ? null : Math.round((slowNow.bytesDown - down0) / 1024);
      if (process.env.PERF_LOADED) console.log(`    loaded: ${JSON.stringify(await page.eval('__join.loaded()'))}`);
      const b = await metrics(page);
      await page.eval('__join.stop()');
      if (shotName) await shot(page, shotName);
      const d = (k) => (b[k] || 0) - (a[k] || 0);
      return {
        ...st.marks,
        span: +(st.marks.liveFrame - st.marks.userFrame).toFixed(1),
        longN: st.long.length,
        longMs: st.long.reduce((x, y) => x + y, 0),
        longMax: Math.max(0, ...st.long),
        layouts: d('LayoutCount'),
        layoutMs: Math.round(d('LayoutDuration') * 1000),
        styleMs: Math.round(d('RecalcStyleDuration') * 1000),
        scriptMs: Math.round(d('ScriptDuration') * 1000),
        chunks: st.chunks,
        sessionKB: st.sessionKB,
        liveKB: st.liveKB,
        wireKB,
        check: st.check,
      };
    };
    const away = async () => {
      await page.eval(`location.hash = ${JSON.stringify(idle.id)}`);
      await sleep(2500);
    };
    const runs = [];
    for (let r = 0; r < REPEATS; r++) {
      if (r) await away();
      runs.push(await once(r === 0 ? `${name}-joined` : null));
    }
    const m = (k) => median(runs.map((x) => x[k]));
    const row = { join: true };
    for (const k of [...JOIN_MARKS, 'span', 'longN', 'longMs', 'longMax', 'layouts', 'layoutMs', 'styleMs', 'scriptMs', 'chunks', 'sessionKB', 'liveKB', 'wireKB']) row[k] = m(k);
    row.check = runs[runs.length - 1].check;
    row.runs = runs.map((x) => x.liveFrame);
    note(name, row);
    // the CPU profile of one more switch
    await away();
    await page.send('Profiler.enable');
    await page.send('Profiler.setSamplingInterval', { interval: 100 });
    await page.send('Profiler.start');
    await once();
    const prof = (await page.send('Profiler.stop')).result.profile;
    fs.writeFileSync(path.join(out, `${name}-profile.txt`), profileText(prof));
    console.log(profileText(prof, 14).replace(/^/gm, '    '));
    if (cpu > 1) await page.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    await close(page);
  }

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
    // switching to a session whose long turn is at work (see the top of this file)
    'join-desk': () => join('join-desk', desk),
    'join-desk-net': () => join('join-desk-net', desk, { net: true }),
    'join-phone': () => join('join-phone', phone),
    'join-phone-net': () => join('join-phone-net', phone, { net: true }),
    'join-phone-slow': () => join('join-phone-slow', phone, { net: true, cpu: 4 }),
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
  let link = null;
  try {
    server = await startServer(root, world);
    if (ONLY.some((s) => /^join-.*-(net|slow)$/.test(s))) slowNow = link = await slowLink(SLOW_PORT, PORT);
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
    if (link) link.close();
    if (server) await stopAndWait(server.pid);
    await removeDir(world);
  }
  return rows;
}

if (PORT === 3939 || SLOW_PORT === 3939) {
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
  const joins = after.filter((x) => x.join);
  if (joins.length) {
    const col = (x, y) => `${String(Math.round(x)).padStart(6)} → ${String(Math.round(y)).padEnd(6)}`;
    console.log('\n                     newest shown ms    YOU line → newest   long tasks ms      layouts');
    for (const r of joins) {
      const b = before.find((x) => x.join && x.name === r.name);
      if (b) console.log(`  ${r.name.padEnd(18)} ${col(b.liveFrame, r.liveFrame)}  ${col(b.span, r.span)}  ${col(b.longMs, r.longMs)}  ${col(b.layouts, r.layouts)}`);
    }
  }
}
console.log(`\nresults: ${path.join(OUT, 'results.jsonl')}`);
