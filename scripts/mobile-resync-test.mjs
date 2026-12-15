// Regression test for mobile stale/hung recovery:
//   Part 1 (unit): api.js timeout & cache:no-store, getPass hang release, readSSE connectTimeout,
//                  SessionHub pagehide -> visibilitychange/pageshow(persisted:false) & sleep/online reconnect
//   Part 2 (E2E):  headless Chrome (390x844 mobile) against an isolated mock server verifying:
//                  - Cache-Control: no-store on /api/sessions and /api/events
//                  - Silent dead SSE + background turn completion -> auto resync to latest turn on resume
//                  - One shared refresh per snapshot, quiet reconnects and live individual changes
//                  - Failed/timed-out focusSession -> #log-conn retry banner -> automatic recovery
//                  - Transient /api/config failure on boot -> automatic recovery to live session
// Uses only temporary folders (CRUNCH_SCRATCH or os.tmpdir) and mock models; never touches port 3939.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { launchBrowser } from './lib/cdp.mjs';
import { fakeAcpAgents } from './lib/testserver.mjs';
import { passFor, passHeaders, changes } from './lib/page-pass.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let passed = 0;
const ok = (name) => {
  passed++;
  console.log(`ok   ${name}`);
};

// ── Part 1: Unit checks for web/js/api.js and web/js/sessions.js ────────────
async function runUnitChecks() {
  const winListeners = new Map();
  const docListeners = new Map();
  const addL = (map) => (type, fn) => {
    if (!map.has(type)) map.set(type, []);
    map.get(type).push(fn);
  };
  const emitL = (map, type, ev = {}) => {
    for (const fn of map.get(type) || []) fn(ev);
  };

  const origWindow = globalThis.window;
  const origDocument = globalThis.document;
  const origFetch = globalThis.fetch;
  const origLocation = globalThis.location;

  globalThis.window = {
    addEventListener: addL(winListeners),
    removeEventListener: () => {},
  };
  globalThis.document = {
    visibilityState: 'visible',
    addEventListener: addL(docListeners),
    removeEventListener: () => {},
    documentElement: { lang: 'ja' },
  };
  globalThis.location = { assign: () => {} };

  const makeJsonRes = (obj, status = 200) => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => obj,
  });

  // Install a controllable mock fetch before dynamically importing api.js
  let fetchHandler = async () => makeJsonRes({});
  const fetchCalls = [];
  globalThis.fetch = (url, init = {}) => {
    fetchCalls.push({ url: String(url), init });
    return fetchHandler(String(url), init);
  };

  try {
    const apiMod = await import(`${pathToFileURL(path.join(ROOT, 'web', 'js', 'api.js')).href}?t=${Date.now()}`);
    const sesMod = await import(`${pathToFileURL(path.join(ROOT, 'web', 'js', 'sessions.js')).href}?t=${Date.now()}`);
    await sleep(10); // let initial module-load getPass() settle

    // T1: api() sends cache: 'no-store' and aborts hung GET after timeout
    fetchCalls.length = 0;
    fetchHandler = (_url, init) =>
      new Promise((_resolve, reject) => {
        if (init.signal) {
          init.signal.addEventListener('abort', () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })), { once: true });
        }
      });
    let timedOut = null;
    try {
      await apiMod.api('GET', '/api/sessions/dead', undefined, { timeout: 60 });
    } catch (err) {
      timedOut = err;
    }
    assert.ok(timedOut && timedOut.timeout === true && timedOut.code === 'TIMEOUT', `expected TIMEOUT, got ${timedOut}`);
    assert.equal(fetchCalls[0].init.cache, 'no-store', 'api() must pass cache: no-store');
    ok('unit: api() aborts hung fetch on timeout and sets cache: no-store');

    // T2: getPass() does not stay wedged if /api/pass fails, and recovers on next call
    let passAttempt = 0;
    fetchHandler = async (url) => {
      if (url === '/api/pass') {
        passAttempt++;
        if (passAttempt === 1) throw new Error('network down');
        return makeJsonRes({ pass: 'fresh-token-123' });
      }
      return makeJsonRes({});
    };
    const p1 = await apiMod.getPass(true);
    assert.equal(p1, null);
    const p2 = await apiMod.getPass();
    assert.equal(p2, 'fresh-token-123');
    ok('unit: getPass() releases lock after failure and recovers');

    // T3: readSSE() aborts hung initial connect on connectTimeout
    fetchHandler = (_url, init) =>
      new Promise((_resolve, reject) => {
        if (init.signal) {
          init.signal.addEventListener('abort', () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })), { once: true });
        }
      });
    let sseErr = null;
    try {
      await apiMod.readSSE('/api/events', { onEvent: () => {}, connectTimeout: 60 });
    } catch (err) {
      sseErr = err;
    }
    assert.ok(sseErr && sseErr.timeout === true, `expected SSE connect TIMEOUT, got ${sseErr}`);
    ok('unit: readSSE() aborts hung initial connection after connectTimeout');

    // T4 & T5 & T6: SessionHub pagehide -> visibilitychange/pageshow(persisted:false) + silent dead socket recovery
    const sseStreams = [];
    const makeHangingSSE = (sessionsPayload, signal) => {
      const enc = new TextEncoder();
      let sent = false;
      return {
        ok: true,
        status: 200,
        body: {
          getReader() {
            return {
              read() {
                if (!sent) {
                  sent = true;
                  return Promise.resolve({ value: enc.encode(`data: ${JSON.stringify({ type: 'sessions', sessions: sessionsPayload })}\n\n`), done: false });
                }
                // Hang forever until aborted (simulates silently dead mobile TCP socket)
                return new Promise((_res, rej) => {
                  if (signal) {
                    if (signal.aborted) rej(new Error('aborted'));
                    else signal.addEventListener('abort', () => rej(new Error('aborted')), { once: true });
                  }
                });
              },
            };
          },
        },
      };
    };

    let serverTurnCount = 1;
    fetchHandler = async (url, init) => {
      if (url === '/api/events') {
        const entry = { aborted: false, signal: init.signal };
        if (init.signal) init.signal.addEventListener('abort', () => (entry.aborted = true), { once: true });
        sseStreams.push(entry);
        return makeHangingSSE([{ id: 's1', seq: 1, title: 'Chat', turns: serverTurnCount, updatedAt: Date.now(), state: 'idle' }], init.signal);
      }
      return makeJsonRes({});
    };

    const syncs = [];
    const hub = new sesMod.SessionHub({
      onSync: (list) => syncs.push(list.map((s) => s.turns)),
    });
    hub.start();
    await hub.ready;
    assert.equal(sseStreams.length, 1);
    assert.deepEqual(syncs, [[1]]);

    // Simulate iOS pagehide followed by visibilitychange(visible) WITHOUT pageshow(persisted:true)
    emitL(winListeners, 'pagehide', {});
    await sleep(20);
    assert.equal(hub.leaving, true);
    assert.equal(sseStreams[0].aborted, true);

    serverTurnCount = 2;
    globalThis.document.visibilityState = 'visible';
    emitL(docListeners, 'visibilitychange', {});
    await sleep(40);
    assert.equal(hub.leaving, false, 'visibilitychange(visible) must clear hub.leaving');
    assert.equal(sseStreams.length, 2, 'must reconnect /api/events after pagehide + visibilitychange');
    assert.deepEqual(syncs[syncs.length - 1], [2], 'must receive fresh session turn count on reconnect');
    ok('unit: SessionHub clears leaving and reconnects on visibilitychange after pagehide');

    // Simulate silent sleep: socket #2 never errored, hidden for > 3s, then visible again
    globalThis.document.visibilityState = 'hidden';
    emitL(docListeners, 'visibilitychange', {});
    hub.hiddenAt = Date.now() - 5000;
    serverTurnCount = 3;
    globalThis.document.visibilityState = 'visible';
    emitL(docListeners, 'visibilitychange', {});
    await sleep(40);
    assert.equal(sseStreams[1].aborted, true, 'dead socket must be aborted on resume after >3s away');
    assert.equal(sseStreams.length, 3, 'new /api/events connection must be opened');
    assert.deepEqual(syncs[syncs.length - 1], [3], 'onSync must receive latest turns after resume');
    ok('unit: SessionHub replaces silently dead socket on resume and triggers onSync');

    // Simulate online event
    serverTurnCount = 4;
    emitL(winListeners, 'online', {});
    await sleep(40);
    assert.equal(sseStreams.length, 4, 'online event must reconnect immediately');
    assert.deepEqual(syncs[syncs.length - 1], [4]);
    ok('unit: SessionHub reconnects immediately on online event');

    // Cleanup watchdog and prevent reconnect scheduling after test ends
    hub.leaving = true;
    clearInterval(hub.watchdogTimer);
    clearTimeout(hub.retryTimer);
    if (hub.ctl) hub.ctl.abort();
  } finally {
    globalThis.window = origWindow;
    globalThis.document = origDocument;
    globalThis.fetch = origFetch;
    globalThis.location = origLocation;
  }
}

// ── Part 2: E2E mobile Chrome verification against an isolated mock server ──
async function pickFreePort(from = 4500, span = 200) {
  for (let i = 0; i < span; i++) {
    const p = from + i;
    const free = await new Promise((resolve) => {
      const s = net.createServer().once('error', () => resolve(false)).once('listening', () => s.close(() => resolve(true)));
      s.listen(p, '127.0.0.1');
    });
    if (free) return p;
  }
  throw new Error('no free port');
}

// Runs inside the disposable page after recovery. Exercise the real subscribers without timing thresholds.
async function checkSnapshots(id) {
  const { SessionHub, SessionBar, Switcher } = await import('/js/sessions.js');
  const { CrossBoss } = await import('/js/xboss.js');
  const { GmCards } = await import('/js/gm-cards.js');
  const { GmTodo } = await import('/js/gm-todo.js');
  const check = (value, message) => { if (!value) throw new Error(message); };
  let hub;
  const reconnect = SessionHub.prototype.reconnect;
  SessionHub.prototype.reconnect = function () { hub = this; };
  window.dispatchEvent(new Event('online'));
  SessionHub.prototype.reconnect = reconnect;
  check(hub?.get(id), 'resumed session missing');
  const gm = { ...hub.get(id), kind: 'gm', state: 'idle', modelLabel: 'Test model',
    gm: { shown: true, held: 'usage', wakes: 1, notices: 2, noticePaused: true } };
  const rows = Array.from({ length: 99 }, (_, i) => ({
    id: 'case' + i, seq: i + 10, title: 'Session ' + i, state: 'idle', gmWatched: true,
  }));
  let counts, pings = 0, measures = 0;
  for (const [type, method] of [[SessionBar, 'render'], [Switcher, 'refresh'], [CrossBoss, 'sync'], [GmCards, 'sync'], [GmTodo, 'sync']]) {
    const original = type.prototype[method];
    type.prototype[method] = function (...args) {
      (counts[type.name] ??= []).push(args[0]?.quiet);
      return original.apply(this, args);
    };
  }
  SessionBar.prototype.ping = () => { pings++; };
  function snapshot(sessions) {
    counts = {};
    hub.onEvent({ type: 'sessions', sessions });
    check(Object.keys(counts).length === 5 && Object.values(counts).every(c => c.length === 1),
      'expected one shared refresh for ' + sessions.length + ' rows: ' + Object.entries(counts).map(([k, c]) => k + '=' + c.length));
    check(counts.CrossBoss[0] && counts.GmCards[0], 'snapshot must be quiet');
  }
  snapshot([gm, ...rows]);
  const kids = document.getElementById('gmaster-kids');
  const held = document.getElementById('gmaster-held');
  check(!kids.hidden && kids.textContent.includes('99') && kids.classList.contains('has-notice'), 'GM summary');
  check(!held.hidden && !held.querySelector('.gmaster-held-on').hidden, 'GM hold');
  check(document.getElementById('log-session').title.includes(gm.modelLabel), 'focused model');
  const observer = new MutationObserver(() => {});
  for (const el of [kids, held]) {
    observer.observe(el, { subtree: true, attributes: true, childList: true, characterData: true });
    const read = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight').get;
    Object.defineProperty(el, 'offsetHeight', { get() { measures++; return read.call(this); } });
  }
  snapshot([gm, ...rows.map(s => ({ ...s }))]);
  check(!observer.takeRecords().length && !measures, 'unchanged GM lines were rewritten or measured');
  observer.disconnect();
  const running = { ...rows[0], state: 'working' };
  snapshot([gm, running, ...rows.slice(1)]);
  check(measures > 0 && !pings, 'changed GM summary was not measured quietly');
  hub.onEvent({ type: 'session', session: { ...running, state: 'done' } });
  check(pings === 1 && counts.SessionBar.length === 2 && document.title.includes('✓1'), 'immediate completion alert and badge');
  snapshot([gm, running]);
  snapshot([gm, { ...running, state: 'done' }]);
  check(pings === 1 && !kids.textContent.includes('99'), 'quiet completion and removal');
  hub.onEvent({ type: 'session', session: { ...gm, gm: { shown: true } } });
  check(held.hidden && !kids.classList.contains('has-notice'), 'cleared hold and notices');
  hub.onEvent({ type: 'session.removed', id: running.id });
  check(kids.hidden && !document.title.includes('✓1'), 'individual removal');
  snapshot([]);
  snapshot([]);
  check(!hub.all().length && !document.querySelector('.stabs .stab'), 'empty snapshot');
}

async function runE2EChecks() {
  const browser = await launchBrowser();
  if (!browser) {
    console.log('skip E2E: no Chrome / Edge / Chromium found');
    return;
  }
  const baseTmp = process.env.CRUNCH_SCRATCH && fs.existsSync(process.env.CRUNCH_SCRATCH) ? process.env.CRUNCH_SCRATCH : os.tmpdir();
  const tmp = fs.mkdtempSync(path.join(baseTmp, 'crunch-resync-'));
  const dataDir = path.join(tmp, 'data');
  const ws = path.join(tmp, 'ws');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(ws, { recursive: true });
  fs.writeFileSync(path.join(ws, 'README.md'), '# resync test\n');

  const PORT = await pickFreePort();
  const BASE = `http://127.0.0.1:${PORT}`;
  const F = path.join(ROOT, 'scripts', 'fixtures');
  const env = {
    ...process.env,
    PORT: String(PORT),
    CRUNCH_PROVIDER: 'mock',
    CRUNCH_WORKSPACE: ws,
    CRUNCH_DATA_DIR: dataDir,
    CRUNCH_TEST_TEMP_ROOT: path.join(tmp, 'temp'),
    CRUNCH_MOCK_SPEED: '6',
    CRUNCH_AUTO_APPROVE: '1',
    CRUNCH_CLAUDE_BIN: path.join(F, 'fake-claude.mjs'),
    CRUNCH_CODEX_BIN: path.join(F, 'fake-codex.mjs'),
    CRUNCH_GROK_BIN: path.join(F, 'fake-acp.mjs'),
    CRUNCH_GEMINI_BIN: path.join(F, 'fake-acp.mjs'),
    ...fakeAcpAgents(F),
    GEMINI_API_KEY: 'fake-gemini-key',
    FAKE_ACP_SIGNIN: '1',
  };

  const server = spawn(process.execPath, [path.join(ROOT, 'server', 'index.js')], { cwd: ROOT, env, stdio: 'ignore' });

  const rawGet = (p) =>
    new Promise((resolve, reject) => {
      const req = http.get({ host: '127.0.0.1', port: PORT, path: p }, (res) => {
        resolve({ status: res.statusCode, headers: res.headers, res });
      });
      req.on('error', reject);
    });

  const api = async (method, p, body) => {
    const pass = changes(method) ? await passFor(PORT) : null;
    return new Promise((resolve, reject) => {
      const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
      const req = http.request(
        { host: '127.0.0.1', port: PORT, path: p, method, headers: { ...(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}), ...passHeaders(pass) } },
        (res) => {
          let b = '';
          res.setEncoding('utf8');
          res.on('data', (c) => (b += c));
          res.on('end', () => {
            try { resolve(JSON.parse(b)); } catch { resolve(null); }
          });
        },
      );
      req.on('error', reject);
      req.end(data || undefined);
    });
  };

  const finishTurnOnServer = async (sid, text) => {
    await api('POST', `/api/sessions/${sid}/turn`, { content: text, display: { text } });
    for (let i = 0; i < 120; i++) {
      const d = await api('GET', `/api/sessions/${sid}`);
      const p = d && d.session && d.session.pending;
      if (p && p.id) await api('POST', '/api/approval', { id: p.id, decision: 'allow' });
      if (d && !d.run && d.turns.some((t) => t.display && t.display.text === text)) return d;
      await sleep(150);
    }
    throw new Error(`turn did not finish for ${text}`);
  };

  const waitUntil = async (page, expr, timeout = 12000) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      if (await page.eval(expr).catch(() => false)) return true;
      await sleep(80);
    }
    throw new Error(`timeout waiting for: ${expr}`);
  };

  try {
    for (let i = 0; i < 60; i++) {
      try { if (await api('GET', '/api/sessions')) break; } catch {}
      await sleep(200);
    }

    // E1: HTTP Cache-Control headers
    const rSes = await rawGet('/api/sessions');
    rSes.res.resume();
    assert.ok(String(rSes.headers['cache-control'] || '').includes('no-store'), `/api/sessions Cache-Control=${rSes.headers['cache-control']}`);
    const rEv = await rawGet('/api/events');
    const evCc = String(rEv.headers['cache-control'] || '');
    rEv.res.destroy();
    assert.ok(evCc.includes('no-store') && evCc.includes('no-cache'), `/api/events Cache-Control=${evCc}`);
    ok('e2e: /api/sessions and /api/events return Cache-Control: no-store');

    // Create two sessions with initial turns
    const sA = await api('POST', '/api/sessions', {});
    await finishTurnOnServer(sA.id, 'TURN_ONE_ALPHA');
    const sB = await api('POST', '/api/sessions', {});
    await finishTurnOnServer(sB.id, 'SESSION_B_LATEST');

    const MOBILE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

    // E2: Mobile page goes to background with a dead /api/events socket while Turn 2 completes on server -> catches up on resume
    const ctx1 = await browser.createContext();
    const p1 = await browser.page({ width: 390, height: 844, mobile: true, userAgent: MOBILE_UA, logs: true, contextId: ctx1.id });
    try {
      await p1.send('Page.addScriptToEvaluateOnNewDocument', {
        source: `
          (() => {
            try { localStorage.setItem('adhd-herness:lang', 'ja'); } catch {}
            window.__dropEvents = false;
            window.__eventsOpens = 0;
            const origFetch = window.fetch.bind(window);
            window.fetch = (input, init) => {
              const url = typeof input === 'string' ? input : (input && input.url) || '';
              if (url.includes('/api/events')) {
                window.__eventsOpens++;
                if (window.__dropEvents) {
                  // Simulate silently dead socket until signal aborts
                  return new Promise((_res, rej) => {
                    if (init && init.signal) {
                      if (init.signal.aborted) rej(new DOMException('Aborted', 'AbortError'));
                      else init.signal.addEventListener('abort', () => rej(new DOMException('Aborted', 'AbortError')), { once: true });
                    }
                  });
                }
              }
              return origFetch(input, init);
            };
          })();
        `,
      });
      await p1.go(`${BASE}/#${sA.id}`);
      await waitUntil(p1, "document.getElementById('transcript')?.textContent?.includes('TURN_ONE_ALPHA')");

      // Simulate iOS backgrounding (pagehide aborts /api/events), while network is temporarily dead
      await p1.eval(`(() => {
        window.__dropEvents = true;
        window.dispatchEvent(new Event('pagehide'));
      })()`);
      await sleep(100);

      // Server finishes TURN_TWO_BETA while the phone is backgrounded
      await finishTurnOnServer(sA.id, 'TURN_TWO_BETA');
      const beforeResume = await p1.eval("document.getElementById('transcript').textContent");
      assert.equal(beforeResume.includes('TURN_TWO_BETA'), false, 'turn 2 should not yet be in stale DOM before resume');

      // Phone wakes up (network back + visibilitychange visible, without pageshow persisted)
      await p1.eval(`(() => {
        window.__dropEvents = false;
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
        document.dispatchEvent(new Event('visibilitychange'));
      })()`);

      await waitUntil(p1, "document.getElementById('transcript')?.textContent?.includes('TURN_TWO_BETA')", 12000);
      const opens = await p1.eval('window.__eventsOpens');
      assert.ok(opens >= 2, `expected /api/events reconnect, opens=${opens}`);
      ok('e2e: mobile resumes after pagehide + background turn and catches up to latest LOG');
      await p1.eval(`(${checkSnapshots.toString()})(${JSON.stringify(sA.id)})`);
      ok('e2e: shared refresh counts, stable GM lines, live alerts, removals and empty snapshots');
    } finally {
      p1.close();
      await ctx1.dispose();
    }

    // E3: Transient focusSession failure shows retry banner and auto-recovers to latest session
    const ctx2 = await browser.createContext();
    const p2 = await browser.page({ width: 390, height: 844, mobile: true, userAgent: MOBILE_UA, logs: true, contextId: ctx2.id });
    try {
      await p2.send('Page.addScriptToEvaluateOnNewDocument', {
        source: `
          (() => {
            try { localStorage.setItem('adhd-herness:lang', 'ja'); } catch {}
            window.__failSessionOnce = ${JSON.stringify(sB.id)};
            window.__failedOnce = false;
            const origFetch = window.fetch.bind(window);
            window.fetch = (input, init) => {
              const url = typeof input === 'string' ? input : (input && input.url) || '';
              if (window.__failSessionOnce && url.includes('/api/sessions/' + window.__failSessionOnce + '?')) {
                window.__failSessionOnce = null;
                window.__failedOnce = true;
                return Promise.reject(new Error('simulated transient mobile socket drop'));
              }
              return origFetch(input, init);
            };
          })();
        `,
      });
      await p2.go(`${BASE}/#${sB.id}`);
      await waitUntil(p2, "window.__failedOnce === true", 8000);
      await waitUntil(p2, "document.getElementById('transcript')?.textContent?.includes('SESSION_B_LATEST') && document.getElementById('log-conn')?.hidden === true", 10000);
      ok('e2e: focusSession recovers automatically after transient fetch failure and hides banner');
    } finally {
      p2.close();
      await ctx2.dispose();
    }

    // E4: Transient /api/config failure on boot auto-retries and loads the session
    const ctx3 = await browser.createContext();
    const p3 = await browser.page({ width: 390, height: 844, mobile: true, userAgent: MOBILE_UA, logs: true, contextId: ctx3.id });
    try {
      await p3.send('Page.addScriptToEvaluateOnNewDocument', {
        source: `
          (() => {
            try { localStorage.setItem('adhd-herness:lang', 'ja'); } catch {}
            window.__failConfigOnce = true;
            window.__configFailed = false;
            const origFetch = window.fetch.bind(window);
            window.fetch = (input, init) => {
              const url = typeof input === 'string' ? input : (input && input.url) || '';
              if (window.__failConfigOnce && url.includes('/api/config')) {
                window.__failConfigOnce = false;
                window.__configFailed = true;
                return Promise.reject(new Error('simulated tailnet wake delay'));
              }
              return origFetch(input, init);
            };
          })();
        `,
      });
      await p3.go(`${BASE}/#${sB.id}`);
      await waitUntil(p3, "window.__configFailed === true", 6000);
      await waitUntil(p3, "document.getElementById('transcript')?.textContent?.includes('SESSION_B_LATEST')", 10000);
      ok('e2e: boot() auto-retries after transient /api/config failure and reaches latest state');
    } finally {
      p3.close();
      await ctx3.dispose();
    }
  } finally {
    await browser.close().catch(() => {});
    try { server.kill(); } catch {}
    await sleep(600);
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
  }
}

await runUnitChecks();
await runE2EChecks();
console.log(`\n✓ mobile-resync-test: ${passed} checks passed`);
process.exit(0);
