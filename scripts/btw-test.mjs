// /btw ephemeral side-question automated tests:
//   1. slashCommands() & frontend parseBtwCommand() filtering across normal, GM, skill, character, and review sessions
//   2. POST /api/sessions/:id/btw SSE streaming (normal + GM) with zero mutation to turns, messages,
//      harnessSessions, rewinds, queue, running state, or disk LOG
//   3. Concurrent /btw while a main turn is running (main turn stays uninterrupted, no steer/queue pollution)
//   4. Concurrency races: 3 rapid consecutive /btw requests, req.close (complete: true) non-abort,
//      real disconnect abort signal + short elapsed time, and waitProbe() disconnect / superseding races
//   5. Claude Code forkSession && noTools alongside running live process, fork-failure fallback,
//      and rewindPending guard (never --resume pre-rewind dropped turns; carry kept LOG only)
//   6. Codex forkSession && noTools, fork-rejection fallback, running-main fallback, and rewindPending guard
//   7. ACP model-switch failure under noTools (never silently answers with a different model)
//   8. Mid-stream error after partial text, secret/email redaction on btw.error, and frontend BtwPanel
//      EOF-without-btw.done / partial-error / HTTP 400 localized JSON error handling
//   9. Validation errors (empty /btw, unsupported session kinds, unknown session)
// Uses only fake CLIs (fake-claude.mjs, fake-codex.mjs, fake-acp.mjs) and mock runners; never calls a real model or API.
import { TEST_DATA_DIR } from './lib/test-env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { checkDataDir, testPath } from './lib/test-paths.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.env.CRUNCH_CLAUDE_BIN = path.join(ROOT, 'scripts', 'fixtures', 'fake-claude.mjs');
process.env.CRUNCH_CODEX_BIN = path.join(ROOT, 'scripts', 'fixtures', 'fake-codex.mjs');
process.env.CRUNCH_GROK_BIN = path.join(ROOT, 'scripts', 'fixtures', 'fake-acp.mjs');
process.env.CRUNCH_MOCK_SPEED = '10';

await checkDataDir();

const { SessionStore } = await import('../server/sessions.js');
const { HarnessRegistry } = await import('../server/harness/index.js');
const { slashCommands } = await import('../server/skills/command.js');
const { btwRoute } = await import('../server/routes/btw.js');
const { BtwController } = await import('../server/btw.js');
const { parseBtwCommand, canBtwSession, toolPolicyForSession, BtwPanel } = await import('../web/js/btw.js');
const { runAcpTurn } = await import('../server/harness/acp.js');
const { resolveBin } = await import('../server/harness/bin.js');

let pass = 0;
let fail = 0;
function check(ok, msg) {
  if (ok) {
    pass++;
    console.log(`  PASS  ${msg}`);
  } else {
    fail++;
    console.error(`  FAIL  ${msg}`);
  }
}

const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-btw-test-'));
const workDir = path.join(tmpBase, 'work');
fs.mkdirSync(workDir, { recursive: true });
const sessionsDir = path.join(TEST_DATA_DIR, 'sessions');

function waitIdle(store, sid, timeoutMs = 15000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      if (!store.runs.has(sid)) return resolve();
      if (Date.now() - start > timeoutMs) return reject(new Error(`timeout waiting for ${sid}`));
      setTimeout(tick, 30);
    };
    tick();
  });
}

// Synthetic HTTP req/res for exercising btwRoute SSE & JSON responses without binding a port.
function makeReqRes({ headers = {} } = {}) {
  const req = new EventEmitter();
  req.headers = { 'x-crunch-lang': 'en', ...headers };
  req.complete = true;
  const res = new EventEmitter();
  res.statusCode = 0;
  res.headers = {};
  res.headersSent = false;
  res.writableEnded = false;
  res.destroyed = false;
  res.chunks = [];
  res.events = [];
  res.jsonBody = null;
  res.writeHead = (code, h) => {
    res.statusCode = code;
    res.headers = h || {};
    res.headersSent = true;
  };
  res.write = (chunk) => {
    const text = String(chunk || '');
    res.chunks.push(text);
    for (const block of text.split('\n\n')) {
      for (const line of block.split('\n')) {
        if (!line.startsWith('data:')) continue;
        try {
          res.events.push(JSON.parse(line.slice(5)));
        } catch {
          /* ignore non-JSON */
        }
      }
    }
    return true;
  };
  res.end = (body) => {
    if (body) res.write(body);
    res.writableEnded = true;
    res.emit('finish');
  };
  return { req, res };
}

async function callBtw(deps, sid, body, opts = {}) {
  const { req, res } = makeReqRes(opts);
  const p = `/api/sessions/${sid}/btw`;
  await btwRoute(req, res, new URL(`http://localhost${p}`), p, 'POST', {
    ...deps,
    readJson: async () => body,
    sendJson: (_res, code, data) => {
      res.statusCode = code;
      res.jsonBody = data;
      res.writableEnded = true;
    },
  });
  return { req, res };
}

function snapshotSessionFiles(dir) {
  const snap = {};
  if (!fs.existsSync(dir)) return snap;
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else snap[path.relative(dir, full)] = fs.readFileSync(full, 'utf8');
    }
  };
  walk(dir);
  return snap;
}

// Minimal DOM stub for exercising BtwPanel in Node without a browser.
function makeStubEl() {
  const mk = () => {
    const classes = new Set();
    const el = {
      className: '',
      textContent: '',
      innerHTML: '',
      title: '',
      hidden: false,
      scrollHeight: 0,
      scrollTop: 0,
      clientHeight: 100,
      children: [],
      attrs: {},
      classList: {
        add: (c) => classes.add(c),
        remove: (c) => classes.delete(c),
        toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)),
        contains: (c) => classes.has(c),
      },
      setAttribute: (k, v) => (el.attrs[k] = v),
      addEventListener: () => {},
      append: (...nodes) => el.children.push(...nodes),
      querySelectorAll: () => [],
    };
    return el;
  };
  return { root: mk(), createElement: () => mk() };
}

let store = null;
try {
  // ── 1. slashCommands & parseBtwCommand ────────────────────────────────
  check(
    slashCommands({ provider: 'openai' }).some((c) => c.name === 'btw' && c.scope === 'common') &&
      slashCommands({ provider: 'harness', harness: 'claude-code' }).some((c) => c.name === 'btw') &&
      slashCommands({ provider: 'harness', harness: 'codex' }).some((c) => c.name === 'btw') &&
      slashCommands({ provider: 'harness', harness: 'antigravity' }).some((c) => c.name === 'btw') &&
      slashCommands({ provider: 'harness', harness: 'grok' }).some((c) => c.name === 'btw') &&
      slashCommands({ provider: 'harness', harness: 'gemini' }).some((c) => c.name === 'btw'),
    '/btw appears in slashCommands for normal sessions on every provider and harness',
  );
  const gmCmds = slashCommands({ kind: 'gm', provider: 'harness', harness: 'claude-code' });
  check(
    gmCmds.length === 1 && gmCmds[0].name === 'btw' && gmCmds[0].scope === 'common',
    'GameMaster (kind: gm) exposes /btw only (keeps /compact, /rewind, /review hidden)',
  );
  check(
    slashCommands({ kind: 'skill', provider: 'harness', harness: 'codex' }).length === 0 &&
      slashCommands({ kind: 'character', provider: 'openai' }).length === 0 &&
      slashCommands({ kind: 'review', provider: 'harness', harness: 'claude-code' }).length === 0,
    'skill, character, and review sessions return no slash commands (including /btw)',
  );
  check(
    parseBtwCommand('/btw what is x?')?.question === 'what is x?' &&
      parseBtwCommand('  /BTW\nline1')?.question === 'line1' &&
      parseBtwCommand('/btw')?.question === '' &&
      parseBtwCommand('/btw-other x') === null &&
      parseBtwCommand('hello /btw x') === null &&
      canBtwSession({ kind: null }) === true &&
      canBtwSession({ kind: 'gm' }) === true &&
      canBtwSession({ kind: 'skill' }) === false &&
      canBtwSession({ kind: 'character' }) === false &&
      canBtwSession({ kind: 'review' }) === false,
    'parseBtwCommand and canBtwSession parse /btw cleanly and enforce session eligibility',
  );

  // ── Setup SessionStore + HarnessRegistry ──────────────────────────────
  const harnesses = new HarnessRegistry();
  const fakeSettings = {
    defaultModel: 'mock/mock-agent',
    defaultPermission: 'ask',
    replyLang: 'en',
    harness: harnesses,
    workspaces: [workDir],
    lastWorkspace: workDir,
    addWorkspace: (w) => w,
    setDefaultModel: () => {},
    setDefaultPermission: () => {},
    resolve: (ref) => {
      if (ref === 'claude-code/default') return { ref, provider: 'harness', harness: 'claude-code', model: 'default', label: 'Claude', providerLabel: 'Claude Code', ready: true, vision: true };
      if (ref === 'codex/fake-codex') return { ref, provider: 'harness', harness: 'codex', model: 'fake-codex', label: 'Codex', providerLabel: 'Codex', ready: true, vision: true };
      if (ref && ref.startsWith('grok/')) return { ref, provider: 'harness', harness: 'grok', model: ref.slice(5), label: `Grok (${ref.slice(5)})`, providerLabel: 'Grok Build', ready: true, vision: true };
      return { ref: 'mock/mock-agent', provider: 'mock', model: 'mock-agent', label: 'Mock', providerLabel: 'Mock', ready: true, vision: false };
    },
  };

  let runnerHook = null;
  store = new SessionStore({
    dir: sessionsDir,
    settings: fakeSettings,
    runner: async (opts) => {
      if (runnerHook) return runnerHook(opts);
      if (opts.model.provider === 'harness') {
        return harnesses.runTurn(opts.model.harness, {
          messages: opts.messages,
          emit: opts.emit,
          signal: opts.signal,
          approve: opts.approve,
          workspace: opts.workspace,
          model: opts.model.model,
          resume: opts.harnessSession,
          resumeSessionAt: opts.resumeSessionAt,
          forkSession: opts.forkSession,
          onSession: opts.onHarnessSession,
          onCheckpoint: opts.onCheckpoint,
          carryHistory: opts.carryHistory,
          inbox: opts.inbox,
        });
      }
      opts.emit({ type: 'turn.start' });
      const text = String(opts.messages[opts.messages.length - 1].content || '');
      opts.emit({ type: 'text.delta', text: `main:${text}` });
      opts.emit({ type: 'turn.end', messages: [{ role: 'assistant', content: `main:${text}` }] });
    },
  });

  const btwCtl = new BtwController();
  const deps = { store, settings: fakeSettings, harnesses, btw: btwCtl };

  // ── 2. POST /api/sessions/:id/btw SSE + zero pollution (normal & GM) ──
  const sMain = store.create({ title: 'btw-main', workspace: workDir, modelRef: 'mock/mock-agent' });
  store.startTurn(sMain.id, { content: 'seed turn', display: { text: 'seed turn' } });
  await waitIdle(store, sMain.id);
  await store.savedAll();

  const beforeTurns = JSON.stringify(sMain.turns);
  const beforeMsgs = JSON.stringify(sMain.messages);
  const beforeHarness = JSON.stringify(sMain.harnessSessions || {});
  const beforeRewinds = JSON.stringify(sMain.rewinds || []);
  const beforeQueue = JSON.stringify(sMain.queue || []);
  const beforeFiles = JSON.stringify(snapshotSessionFiles(sessionsDir));

  const r1 = await callBtw(deps, sMain.id, { question: 'what did we do?' });
  const r1Types = r1.res.events.map((e) => e.type);
  const r1Deltas = r1.res.events.filter((e) => e.type === 'text.delta').map((e) => e.text).join('');
  const r1Done = r1.res.events.find((e) => e.type === 'btw.done');
  check(
    r1.res.statusCode === 200 &&
      r1Types[0] === 'btw.start' &&
      r1Types.includes('text.delta') &&
      r1Done &&
      !r1Done.aborted &&
      r1Deltas.includes('what did we do?'),
    'POST /api/sessions/:id/btw streams btw.start -> text.delta -> btw.done',
  );
  await store.savedAll();
  check(
    JSON.stringify(sMain.turns) === beforeTurns &&
      JSON.stringify(sMain.messages) === beforeMsgs &&
      JSON.stringify(sMain.harnessSessions || {}) === beforeHarness &&
      JSON.stringify(sMain.rewinds || []) === beforeRewinds &&
      JSON.stringify(sMain.queue || []) === beforeQueue &&
      !store.runs.has(sMain.id) &&
      JSON.stringify(snapshotSessionFiles(sessionsDir)) === beforeFiles,
    '/btw leaves turns, messages, harnessSessions, rewinds, queue, runs, and disk LOG untouched',
  );

  // GameMaster session (/btw allowed)
  const sGm = store.create({ title: 'GM', workspace: workDir, modelRef: 'mock/mock-agent' });
  sGm.kind = 'gm';
  const rGm = await callBtw(deps, sGm.id, { question: 'status check?' });
  const gmDone = rGm.res.events.find((e) => e.type === 'btw.done');
  check(rGm.res.statusCode === 200 && gmDone && !gmDone.aborted && sGm.turns.length === 0, 'GameMaster session supports /btw without recording a turn');

  // ── 3. Parallel /btw while main turn is running ───────────────────────
  let releaseMain = null;
  let markMainStarted = null;
  const mainStarted = new Promise((r) => (markMainStarted = r));
  runnerHook = (opts) =>
    new Promise((resolve) => {
      opts.emit({ type: 'turn.start' });
      opts.emit({ type: 'text.delta', text: 'working on refactor...' });
      releaseMain = () => {
        opts.emit({ type: 'text.delta', text: ' done.' });
        opts.emit({ type: 'turn.end', messages: [{ role: 'assistant', content: 'working on refactor... done.' }] });
        resolve();
      };
      markMainStarted();
    });

  store.startTurn(sMain.id, { content: 'long main task', display: { text: 'long main task' } });
  await mainStarted;
  const activeRun = store.runs.get(sMain.id);
  const eventsBeforeBtw = activeRun.events.length;

  const rBusy = await callBtw(deps, sMain.id, { question: 'is main still going?' });
  const busyStart = rBusy.res.events.find((e) => e.type === 'btw.start');
  const busyDone = rBusy.res.events.find((e) => e.type === 'btw.done');
  const busyText = rBusy.res.events.filter((e) => e.type === 'text.delta').map((e) => e.text).join('');
  check(
    busyStart?.runningMain === true &&
      busyDone &&
      !busyDone.aborted &&
      busyText.includes('main turn is currently running') &&
      store.runs.get(sMain.id) === activeRun &&
      !activeRun.ac.signal.aborted &&
      activeRun.events.length === eventsBeforeBtw &&
      (sMain.queue || []).length === 0 &&
      (!activeRun.inbox || activeRun.inbox.size === 0),
    '/btw runs in parallel during an active main turn without interrupting, steering, or queueing',
  );

  releaseMain();
  await waitIdle(store, sMain.id);
  runnerHook = null;
  check(sMain.turns.length === 2, 'main turn finishes cleanly after parallel /btw');

  // ── 4. Concurrency races, req.close(complete:true), real disconnect, waitProbe() ──
  // 4a. req.close with req.complete === true must NOT abort the in-flight /btw (Node 16+ POST behavior)
  const reqCloseRR = makeReqRes();
  reqCloseRR.req.complete = true;
  const reqCloseP = btwRoute(reqCloseRR.req, reqCloseRR.res, new URL(`http://localhost/api/sessions/${sMain.id}/btw`), `/api/sessions/${sMain.id}/btw`, 'POST', {
    ...deps,
    readJson: async () => ({ question: '[btw-slow:1200] keep alive after req close' }),
    sendJson: () => {},
  });
  await new Promise((r) => setTimeout(r, 20));
  reqCloseRR.req.emit('close');
  await reqCloseP;
  const reqCloseDone = reqCloseRR.res.events.find((e) => e.type === 'btw.done');
  check(reqCloseDone && !reqCloseDone.aborted, 'req.close with req.complete=true does not spuriously abort /btw');

  // 4b. 3 rapid consecutive /btw requests: #1 and #2 aborted, #3 succeeds cleanly
  const pOne = callBtw(deps, sMain.id, { question: '[btw-slow:6000] first' });
  await new Promise((r) => setTimeout(r, 20));
  const pTwo = callBtw(deps, sMain.id, { question: '[btw-slow:6000] second' });
  await new Promise((r) => setTimeout(r, 20));
  const rThree = await callBtw(deps, sMain.id, { question: 'third wins' });
  const [rOne, rTwo] = await Promise.all([pOne, pTwo]);
  check(
    rOne.res.events.find((e) => e.type === 'btw.done')?.aborted === true &&
      rTwo.res.events.find((e) => e.type === 'btw.done')?.aborted === true &&
      rThree.res.events.find((e) => e.type === 'btw.done')?.aborted === false &&
      !btwCtl.active.has(sMain.id),
    '3 consecutive /btw requests abort #1 and #2, complete #3, and leave active map clean',
  );

  // 4c. Real client disconnect via res.close: verify abort signal fired AND finishes far faster than [btw-slow:6000]
  const discRR = makeReqRes();
  const discStart = Date.now();
  const discP = btwRoute(discRR.req, discRR.res, new URL(`http://localhost/api/sessions/${sMain.id}/btw`), `/api/sessions/${sMain.id}/btw`, 'POST', {
    ...deps,
    readJson: async () => ({ question: '[btw-slow:6000] disconnect me' }),
    sendJson: () => {},
  });
  await new Promise((r) => setTimeout(r, 25));
  const discSlot = btwCtl.active.get(sMain.id);
  let abortReason = null;
  if (discSlot) discSlot.ac.signal.addEventListener('abort', () => (abortReason = discSlot.ac.signal.reason || 'aborted'), { once: true });
  discRR.res.emit('close');
  await discP;
  const discElapsed = Date.now() - discStart;
  check(
    !!discSlot && discSlot.ac.signal.aborted && abortReason === 'client-closed' && discElapsed < 400 && !btwCtl.active.has(sMain.id),
    `client disconnect genuinely aborts in-flight /btw (${discElapsed}ms, reason=${abortReason})`,
  );

  // 4d. waitProbe() disconnect race: disconnect while waitProbe is pending must exit quickly without calling runTurn
  let probeRunCount = 0;
  let resolveProbe1 = null;
  const probeHarness1 = {
    waitProbe: () => new Promise((r) => (resolveProbe1 = r)),
    runTurn: async () => {
      probeRunCount++;
    },
  };
  let probeReady1 = false;
  const probeSettings1 = {
    ...fakeSettings,
    resolve: () => ({ ref: 'claude-code/default', provider: 'harness', harness: 'claude-code', model: 'default', label: 'Claude', ready: probeReady1, reason: probeReady1 ? '' : 'checking' }),
  };
  const wpDiscRR = makeReqRes();
  const wpDiscStart = Date.now();
  const wpDiscP = btwRoute(wpDiscRR.req, wpDiscRR.res, new URL(`http://localhost/api/sessions/${sMain.id}/btw`), `/api/sessions/${sMain.id}/btw`, 'POST', {
    store,
    settings: probeSettings1,
    harnesses: probeHarness1,
    btw: btwCtl,
    readJson: async () => ({ question: 'disconnect during probe' }),
    sendJson: (_res, code, data) => {
      wpDiscRR.res.statusCode = code;
      wpDiscRR.res.jsonBody = data;
    },
  });
  await new Promise((r) => setTimeout(r, 20));
  wpDiscRR.res.emit('close');
  await wpDiscP;
  probeReady1 = true;
  if (resolveProbe1) resolveProbe1();
  await new Promise((r) => setTimeout(r, 20));
  check(
    probeRunCount === 0 && Date.now() - wpDiscStart < 400 && !wpDiscRR.res.headersSent && !btwCtl.active.has(sMain.id),
    'disconnect during waitProbe() aborts immediately without invoking the model',
  );

  // 4e. waitProbe() superseding race: Request 2 overtakes Request 1 waiting in waitProbe(); Request 1 never starts or aborts Request 2
  const probeCalls = [];
  let releaseProbeSlow = null;
  let probeSlowPending = true;
  const probeHarness2 = {
    waitProbe: () => new Promise((r) => (releaseProbeSlow = r)),
    runTurn: async (_h, opts) => {
      const q = String(opts.messages[0].content || '');
      probeCalls.push(q);
      opts.emit({ type: 'text.delta', text: `ok:${q}` });
      opts.emit({ type: 'turn.end', messages: [{ role: 'assistant', content: `ok:${q}` }] });
    },
  };
  const probeSettings2 = {
    ...fakeSettings,
    resolve: () => ({ ref: 'claude-code/default', provider: 'harness', harness: 'claude-code', model: 'default', label: 'Claude', ready: !probeSlowPending, reason: probeSlowPending ? 'checking' : '' }),
  };
  const wp1P = callBtw({ store, settings: probeSettings2, harnesses: probeHarness2, btw: btwCtl }, sMain.id, { question: 'stale-probe-req' });
  await new Promise((r) => setTimeout(r, 20));
  probeSlowPending = false; // Now ready for Request 2
  const wp2Res = await callBtw({ store, settings: probeSettings2, harnesses: probeHarness2, btw: btwCtl }, sMain.id, { question: 'fresh-req' });
  if (releaseProbeSlow) releaseProbeSlow();
  const wp1Res = await wp1P;
  const wp1Done = wp1Res.res.events.find((e) => e.type === 'btw.done');
  check(
    probeCalls.length === 1 &&
      probeCalls[0] === 'fresh-req' &&
      wp2Res.res.events.find((e) => e.type === 'btw.done')?.aborted === false &&
      wp1Done?.aborted === true &&
      !btwCtl.active.has(sMain.id),
    'superseded request waiting in waitProbe() emits terminal aborted btw.done without running model or aborting newer /btw',
  );

  // ── 5. Claude Code: live parallel fork, fallback, and rewindPending guard ──
  const sClaude = store.create({ title: 'claude-btw', workspace: workDir, modelRef: 'claude-code/default' });
  store.startTurn(sClaude.id, { content: '[rewind-echo] kept-turn-secret', display: { text: 'kept-turn-secret' } });
  await waitIdle(store, sClaude.id);
  const origCcSid = sClaude.harnessSessions['claude-code'];
  check(!!origCcSid, `Claude Code session established (${origCcSid})`);

  // Start a live Claude turn that stays active (steer-wait)
  const origCcTurns = sClaude.turns.length;
  store.startTurn(sClaude.id, { content: 'steer-wait', display: { text: 'steer-wait' } });
  const ccWaitStart = Date.now();
  while (Date.now() - ccWaitStart < 10000) {
    const r = store.runs.get(sClaude.id);
    if (r && (r.events || []).some((e) => e.type === 'text.delta')) break;
    await new Promise((res) => setTimeout(res, 30));
  }
  const ccLiveRun = store.runs.get(sClaude.id);
  check(!!ccLiveRun, 'Claude Code main turn is actively running');

  const rCc = await callBtw(deps, sClaude.id, { question: '[btw-echo] quick check' });
  const ccBtwText = rCc.res.events.filter((e) => e.type === 'text.delta').map((e) => e.text).join('');
  check(
    ccBtwText.includes(`resume=${origCcSid}`) &&
      ccBtwText.includes('forked=yes') &&
      ccBtwText.includes('noPersist=yes') &&
      ccBtwText.includes('tools=empty') &&
      ccBtwText.includes('strictMcp=yes') &&
      ccBtwText.includes('maxTurns=1') &&
      ccBtwText.includes('inProgress=yes') &&
      sClaude.harnessSessions['claude-code'] === origCcSid &&
      store.runs.get(sClaude.id) === ccLiveRun &&
      !ccLiveRun.ac.signal.aborted,
    `Claude Code /btw passes --resume --fork-session --no-session-persistence --tools "" --strict-mcp-config --max-turns 1 without stopping live main process`,
  );

  if (ccLiveRun && ccLiveRun.inbox) {
    ccLiveRun.inbox.push({ id: 'rel-1', content: 'finish now', text: 'finish now' });
  }
  await waitIdle(store, sClaude.id);
  const ccLastFull = store.turnOf(sClaude, sClaude.turns[sClaude.turns.length - 1]);
  const ccMainStoppedNotice = (ccLastFull.events || []).some((e) => e.type === 'notice' && e.key === 'srv.notice.prevStopped');
  const ccMainReply = (ccLastFull.events || []).filter((e) => e.type === 'text.delta').map((e) => e.text).join('');
  check(
    sClaude.turns.length === origCcTurns + 1 && !ccMainStoppedNotice && ccMainReply.includes('steered: finish now') && sClaude.harnessSessions['claude-code'] === origCcSid,
    'running Claude Code main turn finishes intact after parallel /btw (not killed by live guard)',
  );

  // Claude fork failure -> single fallback to carryConversation without resume
  const rCcFb = await callBtw(deps, sClaude.id, { question: '[btw-fail-fork] [btw-echo] fallback test' });
  const ccFbText = rCcFb.res.events.filter((e) => e.type === 'text.delta').map((e) => e.text).join('');
  check(
    ccFbText.includes('resume=none') && ccFbText.includes('forked=no') && ccFbText.includes('carry=yes') && sClaude.harnessSessions['claude-code'] === origCcSid,
    'Claude Code /btw falls back to carryConversation when fork resume fails',
  );

  // High-priority: rewindPending active -> Claude /btw MUST NOT pass --resume (uses kept LOG carryConversation only)
  const { turnId: droppedTurnId } = store.startTurn(sClaude.id, { content: '[rewind-echo] dropped-turn-secret', display: { text: 'dropped-turn-secret' } });
  await waitIdle(store, sClaude.id);
  await store.executeRewind(sClaude.id, { turnId: droppedTurnId, mode: 'conversation' });
  check(
    !!(sClaude.rewindPending && sClaude.rewindPending['claude-code']),
    'conversation rewind populates s.rewindPending["claude-code"]',
  );
  const rCcRw = await callBtw(deps, sClaude.id, { question: '[btw-echo] after rewind' });
  const ccRwText = rCcRw.res.events.filter((e) => e.type === 'text.delta').map((e) => e.text).join('');
  check(
    ccRwText.includes('resume=none') &&
      ccRwText.includes('forked=no') &&
      ccRwText.includes('carry=yes') &&
      !!(sClaude.rewindPending && sClaude.rewindPending['claude-code']),
    `Claude Code /btw ignores --resume while rewindPending is active and uses carryConversation (${ccRwText})`,
  );

  // ── 6. Codex: ephemeral thread/fork, fallbacks, and rewindPending guard ─
  const sCodex = store.create({ title: 'codex-btw', workspace: workDir, modelRef: 'codex/fake-codex', permission: 'full' });
  store.startTurn(sCodex.id, { content: 'seed codex', display: { text: 'seed codex' } });
  await waitIdle(store, sCodex.id);
  const origCxTid = sCodex.harnessSessions.codex;
  check(!!origCxTid, `Codex session established (${origCxTid})`);

  // Idle Codex /btw -> thread/fork with ephemeral + noTools, main threadId untouched
  const rCx = await callBtw(deps, sCodex.id, { question: '[btw-echo] codex fork check' });
  const cxText = rCx.res.events.filter((e) => e.type === 'text.delta').map((e) => e.text).join('');
  check(
    cxText.includes(`forkedFrom=${origCxTid}`) &&
      cxText.includes('ephemeral=yes') &&
      cxText.includes('noTools=yes') &&
      !cxText.includes(`threadId=${origCxTid} `) &&
      sCodex.harnessSessions.codex === origCxTid,
    'Codex idle /btw uses ephemeral noTools thread/fork without mutating main threadId',
  );

  // Codex thread/fork rejection -> fallback to thread/start (ephemeral + noTools) + carryConversation
  process.env.FAKE_CODEX_REJECT_FORK = '1';
  let cxFbText = '';
  try {
    const rCxFb = await callBtw(deps, sCodex.id, { question: '[btw-echo] codex reject fork' });
    cxFbText = rCxFb.res.events.filter((e) => e.type === 'text.delta').map((e) => e.text).join('');
  } finally {
    delete process.env.FAKE_CODEX_REJECT_FORK;
  }
  check(
    cxFbText.includes('forkedFrom=none') &&
      cxFbText.includes('ephemeral=yes') &&
      cxFbText.includes('noTools=yes') &&
      cxFbText.includes('carry=yes') &&
      sCodex.harnessSessions.codex === origCxTid,
    'Codex /btw falls back to ephemeral thread/start + carryConversation when thread/fork fails',
  );

  // Codex rewindPending guard -> skips thread/fork, uses thread/start + carryConversation
  sCodex.rewindPending = { codex: { threadId: origCxTid, fork: true } };
  const rCxRw = await callBtw(deps, sCodex.id, { question: '[btw-echo] codex rewind pending' });
  const cxRwText = rCxRw.res.events.filter((e) => e.type === 'text.delta').map((e) => e.text).join('');
  delete sCodex.rewindPending.codex;
  check(
    cxRwText.includes('forkedFrom=none') && cxRwText.includes('carry=yes') && sCodex.harnessSessions.codex === origCxTid,
    'Codex /btw skips thread/fork while rewindPending.codex is active and uses carryConversation',
  );

  // Codex main turn running -> skips thread/fork, uses thread/start + carryConversation + inProgress
  store.startTurn(sCodex.id, { content: 'steer-wait', display: { text: 'steer-wait' } });
  const cxWaitStart = Date.now();
  while (Date.now() - cxWaitStart < 10000) {
    const r = store.runs.get(sCodex.id);
    if (r && (r.events || []).some((e) => e.type === 'text.delta')) break;
    await new Promise((res) => setTimeout(res, 30));
  }
  const cxLiveRun = store.runs.get(sCodex.id);
  const rCxBusy = await callBtw(deps, sCodex.id, { question: '[btw-echo] codex while busy' });
  const cxBusyText = rCxBusy.res.events.filter((e) => e.type === 'text.delta').map((e) => e.text).join('');
  check(
    cxBusyText.includes('forkedFrom=none') &&
      cxBusyText.includes('ephemeral=yes') &&
      cxBusyText.includes('noTools=yes') &&
      cxBusyText.includes('carry=yes') &&
      cxBusyText.includes('inProgress=yes') &&
      sCodex.harnessSessions.codex === origCxTid &&
      store.runs.get(sCodex.id) === cxLiveRun,
    'Codex /btw during running turn uses ephemeral thread/start + carry + inProgress without touching main thread',
  );
  if (cxLiveRun && cxLiveRun.inbox) {
    cxLiveRun.inbox.push({ id: 'cx-rel', content: 'wrap up', text: 'wrap up' });
  }
  await waitIdle(store, sCodex.id);

  // ── 7. ACP model-switch failure under noTools ─────────────────────────
  const sGrokReject = store.create({ title: 'grok-reject', workspace: workDir, modelRef: 'grok/grok-fake-mini' });
  process.env.FAKE_ACP_REJECT_MODEL = '1';
  let rGrokRej;
  try {
    rGrokRej = await callBtw(deps, sGrokReject.id, { question: 'check model' });
  } finally {
    delete process.env.FAKE_ACP_REJECT_MODEL;
  }
  const grokRejErr = rGrokRej.res.events.find((e) => e.type === 'btw.error');
  const grokRejDone = rGrokRej.res.events.find((e) => e.type === 'btw.done');
  check(
    !!grokRejErr && !grokRejDone && /model switch rejected/i.test(grokRejErr.error),
    `ACP /btw returns btw.error when session/set_model fails (${grokRejErr?.error})`,
  );

  const sGrokMissing = store.create({ title: 'grok-missing', workspace: workDir, modelRef: 'grok/grok-nonexistent-99' });
  const rGrokMiss = await callBtw(deps, sGrokMissing.id, { question: 'check missing model' });
  const grokMissErr = rGrokMiss.res.events.find((e) => e.type === 'btw.error');
  check(
    !!grokMissErr && /not available/i.test(grokMissErr.error),
    `ACP /btw returns btw.error when selected model is absent from availableModels (${grokMissErr?.error})`,
  );

  // ACP agent returning neither availableModels nor cfgModel must fail for a non-default model under noTools
  const sGrokNoModels = store.create({ title: 'grok-nomodels', workspace: workDir, modelRef: 'grok/grok-fake-mini' });
  process.env.FAKE_ACP_NO_MODELS = '1';
  let rGrokNoMod;
  try {
    rGrokNoMod = await callBtw(deps, sGrokNoModels.id, { question: 'check unverified model' });
  } finally {
    delete process.env.FAKE_ACP_NO_MODELS;
  }
  const grokNoModErr = rGrokNoMod.res.events.find((e) => e.type === 'btw.error');
  const grokNoModDone = rGrokNoMod.res.events.find((e) => e.type === 'btw.done');
  check(
    !!grokNoModErr && !grokNoModDone && /cannot verify or switch/i.test(grokNoModErr.error),
    `ACP /btw returns btw.error when agent reports neither availableModels nor cfgModel (${grokNoModErr?.error})`,
  );

  // ACP compact: true with noTools: true must NOT treat "/compact ..." as a compaction command
  const acpCompactEvents = [];
  await runAcpTurn(
    {
      id: 'antigravity',
      label: 'Antigravity',
      bin: () => resolveBin('grok', 'GROK_BIN'),
      args: () => ['agent', 'stdio'],
      authPrefer: () => ['cached_token'],
      compact: true,
    },
    {
      messages: [{ role: 'user', content: '/compact explain how this works [echo-prompt]' }],
      emit: (ev) => acpCompactEvents.push(ev),
      approve: async () => 'deny',
      workspace: workDir,
      model: 'default',
      appendSystemPrompt: 'BTW_NO_TOOLS_MARKER',
      carryHistory: () => '<earlier-conversation>{"user":"kept"}</earlier-conversation>',
      noTools: true,
      skills: false,
    },
  );
  const acpCompactText = acpCompactEvents.filter((e) => e.type === 'text.delta').map((e) => e.text).join('');
  const acpCompactCrunch = acpCompactEvents.some((e) => e.type === 'context' && e.crunch);
  check(
    acpCompactText.includes('BTW_NO_TOOLS_MARKER') &&
      acpCompactText.includes('<earlier-conversation>') &&
      acpCompactText.includes('/compact explain how this works') &&
      !acpCompactCrunch,
    'ACP noTools (/btw) does not treat "/compact ..." as compaction and preserves system prompt + carryHistory',
  );

  // btw.start toolPolicy: 'none' for Claude/Codex/Mock, 'deny-approval' for ACP
  const sGrokDef = store.create({ title: 'grok-default', workspace: workDir, modelRef: 'grok/default' });
  const rGrokDef = await callBtw(deps, sGrokDef.id, { question: 'hi [echo-prompt]' });
  const grokStart = rGrokDef.res.events.find((e) => e.type === 'btw.start');
  const mockStart = r1.res.events.find((e) => e.type === 'btw.start');
  const ccStart = rCc.res.events.find((e) => e.type === 'btw.start');
  const cxStart = rCx.res.events.find((e) => e.type === 'btw.start');
  check(
    grokStart?.toolPolicy === 'deny-approval' &&
      mockStart?.toolPolicy === 'none' &&
      ccStart?.toolPolicy === 'none' &&
      cxStart?.toolPolicy === 'none' &&
      toolPolicyForSession({ modelHarness: 'Grok Build', modelRef: 'grok/default' }) === 'deny-approval' &&
      toolPolicyForSession({ modelHarness: 'Claude Code', modelRef: 'claude-code/default' }) === 'none' &&
      toolPolicyForSession({ modelHarness: 'Codex', modelRef: 'codex/fake-codex' }) === 'none' &&
      toolPolicyForSession({ modelHarness: null, modelRef: 'openai/gpt-4o' }) === 'none',
    'toolPolicy distinguishes ACP ("deny-approval") from Claude/Codex/own-loop/Mock ("none")',
  );

  // ── 8. Mid-stream failure, redactText on btw.error, and BtwPanel UX ───
  // 8a. Mid-stream error after partial text emits text.delta AND btw.error (not btw.done)
  const fakeAntKey = `sk-ant-api03-${'1234567890abcdef'.repeat(2)}`; // secret-scan: allow
  const midFailHarnesses = {
    runTurn: async (_h, opts) => {
      opts.emit({ type: 'text.delta', text: 'partial answer ' });
      opts.emit({ type: 'error', message: `mid-stream failure ${fakeAntKey} user@example.com` });
    },
  };
  const rMidFail = await callBtw({ ...deps, harnesses: midFailHarnesses }, sClaude.id, { question: 'mid-stream fail' });
  const midDeltas = rMidFail.res.events.filter((e) => e.type === 'text.delta').map((e) => e.text).join('');
  const midErr = rMidFail.res.events.find((e) => e.type === 'btw.error');
  const midDone = rMidFail.res.events.find((e) => e.type === 'btw.done');
  check(
    midDeltas === 'partial answer ' &&
      !!midErr &&
      !midDone &&
      !midErr.error.includes('sk-ant-api03-') &&
      !midErr.error.includes('user@example.com') &&
      midErr.error.includes('[secret]') &&
      midErr.error.includes('[email]'),
    `mid-stream harness error emits btw.error (not btw.done) and redacts secrets/emails (${midErr?.error})`,
  );

  // 8b. Direct btw.error redaction via mock error marker
  const fakeGhToken = `ghp_${'1234567890abcdefghijklmnopqrstuvwx'}99`; // secret-scan: allow
  const rRedact = await callBtw(deps, sMain.id, { question: `[btw-error:token ${fakeGhToken} from bob@example.org]` });
  const redErr = rRedact.res.events.find((e) => e.type === 'btw.error');
  check(
    !!redErr &&
      !redErr.error.includes('ghp_') &&
      !redErr.error.includes('bob@example.org') &&
      redErr.error.includes('[secret]') &&
      redErr.error.includes('[email]'),
    `btw.error redacts tokens and emails (${redErr?.error})`,
  );

  // 8c. Frontend BtwPanel: partial text + btw.error, EOF without btw.done, and HTTP 400 localized JSON error
  const stub = makeStubEl();
  const prevDocument = globalThis.document;
  const prevFetch = globalThis.fetch;
  globalThis.document = { createElement: stub.createElement };
  try {
    const panel = new BtwPanel({ el: stub.root });

    const sseBody = (events) => {
      const text = events.map((ev) => `data: ${JSON.stringify(ev)}\n\n`).join('');
      const bytes = new TextEncoder().encode(text);
      let sent = false;
      return {
        getReader: () => ({
          read: async () => {
            if (sent) return { done: true, value: undefined };
            sent = true;
            return { done: false, value: bytes };
          },
        }),
      };
    };

    // Pass request stub + SSE EOF without btw.done
    globalThis.fetch = async (url) => {
      if (url === '/api/pass') return { ok: true, status: 200, json: async () => ({ pass: 'test-pass' }) };
      return {
        ok: true,
        status: 200,
        body: sseBody([
          { type: 'btw.start', id: 'b1', model: { label: 'Mock' } },
          { type: 'text.delta', id: 'b1', text: 'partial chunk' },
        ]),
      };
    };
    await panel.ask('sess-eof', 'test eof');
    const eofEntry = panel.entries.get('sess-eof');
    check(
      eofEntry && eofEntry.status === 'error' && eofEntry.text === 'partial chunk' && !!eofEntry.error,
      `BtwPanel marks EOF without btw.done as error while keeping partial text (${eofEntry?.error})`,
    );

    // Partial text + btw.error
    globalThis.fetch = async (url) => {
      if (url === '/api/pass') return { ok: true, status: 200, json: async () => ({ pass: 'test-pass' }) };
      return {
        ok: true,
        status: 200,
        body: sseBody([
          { type: 'btw.start', id: 'b2', model: { label: 'Mock' } },
          { type: 'text.delta', id: 'b2', text: 'halfway ' },
          { type: 'btw.error', id: 'b2', error: 'stream failed' },
        ]),
      };
    };
    await panel.ask('sess-mid', 'test mid error');
    const midEntry = panel.entries.get('sess-mid');
    check(
      midEntry && midEntry.status === 'error' && midEntry.text === 'halfway ' && midEntry.error === 'stream failed',
      'BtwPanel keeps partial text visible when btw.error arrives mid-stream',
    );

    // ACP toolPolicy updates BTW footer text to "approvals auto-denied" instead of "no tools"
    globalThis.fetch = async (url) => {
      if (url === '/api/pass') return { ok: true, status: 200, json: async () => ({ pass: 'test-pass' }) };
      return {
        ok: true,
        status: 200,
        body: sseBody([
          { type: 'btw.start', id: 'b-acp', model: { label: 'Grok' }, toolPolicy: 'deny-approval' },
          { type: 'text.delta', id: 'b-acp', text: 'acp answer' },
          { type: 'btw.done', id: 'b-acp', text: 'acp answer', aborted: false },
        ]),
      };
    };
    await panel.ask('sess-acp-foot', 'acp foot check');
    const acpFootText = panel._ui.foot.textContent;
    globalThis.fetch = async (url) => {
      if (url === '/api/pass') return { ok: true, status: 200, json: async () => ({ pass: 'test-pass' }) };
      return {
        ok: true,
        status: 200,
        body: sseBody([
          { type: 'btw.start', id: 'b-none', model: { label: 'Claude' }, toolPolicy: 'none' },
          { type: 'text.delta', id: 'b-none', text: 'cc answer' },
          { type: 'btw.done', id: 'b-none', text: 'cc answer', aborted: false },
        ]),
      };
    };
    await panel.ask('sess-cc-foot', 'cc foot check');
    const ccFootText = panel._ui.foot.textContent;
    check(
      acpFootText !== ccFootText && /承認要求は自動拒否|approvals auto-denied/.test(acpFootText) && /ツールなし|no tools/.test(ccFootText),
      `BtwPanel switches footer wording for ACP (${acpFootText}) vs non-ACP (${ccFootText})`,
    );

    // HTTP 400 JSON localized error preserved (not collapsed to "HTTP 400")
    globalThis.fetch = async (url) => {
      if (url === '/api/pass') return { ok: true, status: 200, json: async () => ({ pass: 'test-pass' }) };
      return {
        ok: false,
        status: 400,
        json: async () => ({ error: 'Keep the /btw question within 16000 characters.', code: 'tooLong' }),
      };
    };
    await panel.ask('sess-400', 'too long');
    const err400Entry = panel.entries.get('sess-400');
    check(
      err400Entry && err400Entry.status === 'error' && err400Entry.error === 'Keep the /btw question within 16000 characters.',
      `BtwPanel preserves localized HTTP 400 JSON error text (${err400Entry?.error})`,
    );
  } finally {
    if (prevDocument === undefined) delete globalThis.document;
    else globalThis.document = prevDocument;
    if (prevFetch === undefined) delete globalThis.fetch;
    else globalThis.fetch = prevFetch;
  }

  // ── 9. Validation errors (empty /btw, unsupported session kinds, 404) ───
  const rEmpty = await callBtw(deps, sMain.id, { question: '   ' });
  check(rEmpty.res.statusCode === 400 && rEmpty.res.jsonBody?.code === 'empty', 'empty /btw question returns HTTP 400 (code: empty)');

  for (const kind of ['skill', 'character', 'review']) {
    const sBad = store.create({ title: `bad-${kind}`, workspace: workDir, modelRef: 'mock/mock-agent' });
    sBad.kind = kind;
    const rBad = await callBtw(deps, sBad.id, { question: 'allowed?' });
    check(rBad.res.statusCode === 400 && rBad.res.jsonBody?.code === 'unsupported', `kind="${kind}" session rejects /btw with HTTP 400 (code: unsupported)`);
  }

  const rMiss = await callBtw(deps, 'deadbeef1234', { question: 'hello?' });
  check(rMiss.res.statusCode === 404, 'unknown session id returns HTTP 404');
} finally {
  if (store) await store.savedAll();
  await fs.promises.rm(tmpBase, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  await fs.promises.rm(testPath(TEST_DATA_DIR), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

console.log(`\nbtw-test: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
