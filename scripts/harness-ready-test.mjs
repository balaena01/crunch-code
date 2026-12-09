// Regression checks for harness readiness propagation after server restart:
//   node scripts/harness-ready-test.mjs
// Verifies without calling any real CLI or API:
//   1. Connected /api/events clients receive an updated `sessions` event when background
//      harnesses.refreshAll() transitions a session from modelReady: false (checking) to true.
//   2. Sending during an in-flight boot probe (ensureModelReady + startTurn) waits for the probe
//      and succeeds once the harness becomes ready.
//   3. Truly unauthenticated harnesses and API providers without a key remain blocked with the
//      expected error keys (err.harnessNotLoggedIn, err.noKey, err.harnessChecking on timeout).
//   4. Composer.send() supports async canSend() verification without losing drafts or double-sending.
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmpRoot = fs.mkdtempSync(path.join(process.env.CRUNCH_SCRATCH || os.tmpdir(), 'crunch-harness-ready-'));
process.env.CRUNCH_DATA_DIR = path.join(tmpRoot, 'data');
process.env.CRUNCH_TEST_HARNESSES = 'all';
const workDir = path.join(tmpRoot, 'work');
fs.mkdirSync(process.env.CRUNCH_DATA_DIR, { recursive: true });
fs.mkdirSync(workDir, { recursive: true });

const { Settings } = await import('../server/settings.js');
const { HarnessRegistry } = await import('../server/harness/index.js');
const { SessionStore } = await import('../server/sessions.js');

let passed = 0;
let failed = 0;
function check(ok, label) {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}`);
}

function mockSseRes() {
  const res = new EventEmitter();
  res.chunks = [];
  res.writableEnded = false;
  res.destroyed = false;
  res.writeHead = () => {};
  res.write = (chunk) => {
    res.chunks.push(String(chunk));
    return true;
  };
  res.end = () => {
    res.writableEnded = true;
    res.emit('close');
  };
  res.events = () => {
    const out = [];
    for (const raw of res.chunks.join('').split('\n\n')) {
      for (const line of raw.split('\n')) {
        if (line.startsWith('data: ')) {
          try {
            out.push(JSON.parse(line.slice(6)));
          } catch {
            /* ignore non-json */
          }
        }
      }
    }
    return out;
  };
  return res;
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeFakeHarness(id, label, { statusFn, listModelsFn } = {}) {
  return {
    ID: id,
    LABEL: label,
    INSTALL_HINT: '',
    LOGIN_METHODS: [{ id: 'login' }],
    CAPS: { preToolHook: false, reasons: false, instructionsEachTurn: true, steer: true },
    status: statusFn || (async () => ({ installed: true, loggedIn: true, version: '1.0.0' })),
    listModels: listModelsFn || (async () => [{ id: 'sonnet', label: `${label} Sonnet`, vision: true, efforts: ['low', 'high'] }]),
    login: () => false,
    logout: async () => ({ ok: true }),
    runTurn: async () => {},
  };
}

try {
  // ── 1. Boot probe ready: false -> true broadcasts updated sessions over SSE ──
  {
    const probe = deferred();
    const otherProbe = deferred();
    const harnesses = new HarnessRegistry([
      makeFakeHarness('fake-claude', 'Fake Claude', {
        statusFn: () => probe.promise,
      }),
      makeFakeHarness('fake-unused', 'Fake Unused', {
        statusFn: () => otherProbe.promise,
      }),
    ]);
    const settings = new Settings();
    settings.harness = harnesses;

    const sessionsDir = path.join(tmpRoot, 'sessions-1');
    const store = new SessionStore({
      dir: sessionsDir,
      settings,
      runner: async ({ emit }) => {
        emit({ type: 'text.delta', text: 'ok' });
      },
    });
    const session = store.create({ workspace: workDir, modelRef: 'fake-claude/sonnet' });

    const bootRefresh = harnesses.refreshAll().catch(() => {});
    harnesses.onChange(({ id } = {}) => {
      if (!id || store.usesModelPrefix(`${id}/`)) store.broadcastSessions();
    });
    bootRefresh.then(() => store.broadcastSessions());

    // Idle client reconnects right after server boot while probe is still in-flight
    const client = mockSseRes();
    store.feed(client);

    const beforeEvents = client.events().filter((e) => e.type === 'sessions');
    const initialMeta = beforeEvents[0] && beforeEvents[0].sessions.find((x) => x.id === session.id);
    check(beforeEvents.length === 1 && !!initialMeta && initialMeta.modelReady === false && initialMeta.modelReason === 'checking', 'initial SSE sessions snapshot reports modelReady: false and modelReason: checking while boot probe runs');

    // Unused harness resolves first: no unnecessary broadcast yet
    otherProbe.resolve({ installed: false, loggedIn: false });
    await new Promise((r) => setTimeout(r, 10));
    check(client.events().filter((e) => e.type === 'sessions').length === 1, 'unused harness finishing does not spam sessions SSE broadcast');

    // Used harness resolves as logged in
    probe.resolve({ installed: true, loggedIn: true, version: '1.2.3' });
    await bootRefresh;
    await new Promise((r) => setTimeout(r, 10));

    const afterEvents = client.events().filter((e) => e.type === 'sessions');
    const latestMeta = afterEvents[afterEvents.length - 1].sessions.find((x) => x.id === session.id);
    check(afterEvents.length >= 2 && !!latestMeta && latestMeta.modelReady === true && latestMeta.modelReason === '', 'connected SSE client receives updated sessions with modelReady: true after refreshAll completes');
    check(latestMeta && latestMeta.modelLabel === 'Fake Claude Sonnet' && Array.isArray(latestMeta.efforts) && latestMeta.efforts.includes('high'), 'updated SSE sessions also carries refreshed modelLabel and efforts');

    client.end();
  }

  // ── 2. Sending while probe is in-flight waits via ensureModelReady and succeeds ──
  {
    let turnsRun = 0;
    const harnesses = new HarnessRegistry([
      makeFakeHarness('fake-codex', 'Fake Codex', {
        statusFn: async () => {
          await new Promise((r) => setTimeout(r, 50));
          return { installed: true, loggedIn: true, version: '2.0.0' };
        },
      }),
    ]);
    const settings = new Settings();
    settings.harness = harnesses;
    const store = new SessionStore({
      dir: path.join(tmpRoot, 'sessions-2'),
      settings,
      runner: async ({ emit }) => {
        turnsRun++;
        emit({ type: 'text.delta', text: 'hello' });
      },
    });
    const s = store.create({ workspace: workDir, modelRef: 'fake-codex/sonnet' });
    const boot = harnesses.refreshAll();

    check(store.meta(s).modelReady === false && store.meta(s).modelReason === 'checking', 'before probe finishes, session meta shows checking');
    await store.ensureModelReady(s.id, 2000);
    const started = store.startTurn(s.id, { content: 'ping', display: { text: 'ping' } });
    await boot;
    await new Promise((r) => setTimeout(r, 30));
    check(!!started.turnId && turnsRun === 1, 'ensureModelReady waits for in-flight probe so startTurn succeeds without false block');
  }

  // ── 3. Truly not logged in, missing API key, and hung probe still block accurately ──
  {
    const never = new Promise(() => {});
    const harnesses = new HarnessRegistry([
      makeFakeHarness('fake-loggedout', 'Fake LoggedOut', {
        statusFn: async () => ({ installed: true, loggedIn: false, version: '1.0.0' }),
      }),
      makeFakeHarness('fake-hung', 'Fake Hung', {
        statusFn: () => never,
      }),
    ]);
    const settings = new Settings();
    settings.harness = harnesses;
    const store = new SessionStore({
      dir: path.join(tmpRoot, 'sessions-3'),
      settings,
      runner: async () => {},
    });

    await harnesses.refresh('fake-loggedout');
    const sOut = store.create({ workspace: workDir, modelRef: 'fake-loggedout/sonnet' });
    check(store.meta(sOut).modelReady === false && store.meta(sOut).modelReason === 'notLoggedIn', 'logged-out harness reports modelReady: false and modelReason: notLoggedIn');
    await store.ensureModelReady(sOut.id, 500);
    let errOut = null;
    try {
      store.startTurn(sOut.id, { content: 'hi', display: { text: 'hi' } });
    } catch (e) {
      errOut = e;
    }
    check(!!errOut && errOut.status === 400 && errOut.key === 'err.harnessNotLoggedIn', 'logged-out harness is still blocked with err.harnessNotLoggedIn');

    // DeepSeek without API key
    const sApi = store.create({ workspace: workDir, modelRef: 'deepseek/deepseek-chat' });
    check(store.meta(sApi).modelReady === false && store.meta(sApi).modelReason === 'noKey', 'API provider without key reports modelReady: false and modelReason: noKey');
    await store.ensureModelReady(sApi.id, 500);
    let errApi = null;
    try {
      store.startTurn(sApi.id, { content: 'hi', display: { text: 'hi' } });
    } catch (e) {
      errApi = e;
    }
    check(!!errApi && errApi.status === 400 && errApi.key === 'err.noKey', 'API provider without key is still blocked with err.noKey');

    // Hung probe times out cleanly and reports err.harnessChecking
    harnesses.refresh('fake-hung').catch(() => {});
    const sHung = store.create({ workspace: workDir, modelRef: 'fake-hung/sonnet' });
    const t0 = Date.now();
    await store.ensureModelReady(sHung.id, 40);
    const dt = Date.now() - t0;
    let errHung = null;
    try {
      store.startTurn(sHung.id, { content: 'hi', display: { text: 'hi' } });
    } catch (e) {
      errHung = e;
    }
    check(dt >= 30 && !!errHung && errHung.status === 400 && errHung.key === 'err.harnessChecking', `hung probe respects timeout (${dt}ms) and fails with err.harnessChecking`);
  }

  // ── 4. Client Composer.send() async canSend() handling (stale -> ready vs truly not ready) ──
  {
    const { Composer } = await import('../web/js/composer.js');
    const makeEl = (value = '') => ({
      value,
      readOnly: false,
      addEventListener: () => {},
      animate: () => {},
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 40 }),
    });
    const makeUi = () => ({
      combo: { textContent: '', animate: () => {} },
      tier: { textContent: '', style: {} },
      mult: { textContent: '', animate: () => {} },
      chain: { style: {} },
      power: { textContent: '' },
      box: { dataset: {}, style: { setProperty: () => {} }, classList: { toggle: () => {} }, getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 40 }) },
      stage: { textContent: '' },
    });
    const noopSfx = { init: () => {}, deny: () => {}, enterEmpty: () => {}, confirm: () => {}, coin: () => {} };
    const noopFx = { text: () => {}, ring: () => {}, burst: () => {}, coin: () => {} };
    const noopEcon = { effect: () => 0, add: () => {}, stat: () => {} };

    // 4a. Async canSend resolves true -> sends once even if send() is clicked twice while awaiting
    const gate = deferred();
    const sent = [];
    const el1 = makeEl('hello world');
    const c1 = new Composer({
      el: el1,
      sfx: noopSfx,
      fx: noopFx,
      econ: noopEcon,
      ui: makeUi(),
      hudTarget: () => ({ x: 0, y: 0 }),
      canSend: () => gate.promise,
      onSend: (text) => sent.push(text),
    });
    const p1 = c1.send();
    const p2 = c1.send(); // duplicate click while checkingSend === true
    gate.resolve(true);
    await Promise.all([p1, p2]);
    check(sent.length === 1 && sent[0] === 'hello world' && el1.value === '', 'Composer.send() awaits async canSend(), sends once on true, and clears input');

    // 4b. Async canSend resolves false -> does not send and preserves draft
    const sent2 = [];
    const el2 = makeEl('keep my draft');
    const c2 = new Composer({
      el: el2,
      sfx: noopSfx,
      fx: noopFx,
      econ: noopEcon,
      ui: makeUi(),
      hudTarget: () => ({ x: 0, y: 0 }),
      canSend: async () => false,
      onSend: (text) => sent2.push(text),
    });
    await c2.send();
    check(sent2.length === 0 && el2.value === 'keep my draft', 'Composer.send() preserves draft when async canSend() returns false');
  }

  // ── 5. Client SessionHub applies subsequent `sessions` SSE broadcast ──
  {
    const { SessionHub } = await import('../web/js/sessions.js');
    const seen = [];
    const hub = new SessionHub({
      onChange: (meta, prev, initial) => seen.push({ id: meta.id, ready: meta.modelReady, prevReady: prev ? prev.modelReady : null, initial }),
    });
    hub.onEvent({ type: 'sessions', sessions: [{ id: 's1', seq: 1, modelRef: 'claude-code/sonnet', modelLabel: 'sonnet', modelReady: false, modelReason: 'checking', state: 'idle' }] });
    check(hub.get('s1').modelReady === false && hub.get('s1').modelReason === 'checking', 'SessionHub stores initial modelReady: false from boot snapshot');

    hub.onEvent({ type: 'sessions', sessions: [{ id: 's1', seq: 1, modelRef: 'claude-code/sonnet', modelLabel: 'Claude Sonnet', modelReady: true, modelReason: '', state: 'idle' }] });
    check(hub.get('s1').modelReady === true && hub.get('s1').modelLabel === 'Claude Sonnet', 'SessionHub updates modelReady to true when server re-broadcasts sessions');
    check(seen.length === 2 && seen[1].prevReady === false && seen[1].ready === true && seen[1].initial === true, 'SessionHub onChange reports modelReady transition quietly (initial: true)');
  }
} finally {
  try {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  } catch {
    /* ignore cleanup race */
  }
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
