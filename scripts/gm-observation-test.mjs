// Focused Phase 1a/1b tests. No server, CLI, network or model is started.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { setImmediate as tick, setTimeout as delay } from 'node:timers/promises';

const scratch = process.env.CRUNCH_SCRATCH;
assert(scratch && path.isAbsolute(scratch), 'Set CRUNCH_SCRATCH to an isolated test directory.');
const home = fs.mkdtempSync(path.join(scratch, 'gm-phase1-'));
Object.assign(process.env, {
  HOME: home, USERPROFILE: home, TEMP: home, TMP: home, TMPDIR: home,
  CRUNCH_DATA_DIR: home, CRUNCH_WORKSPACE: home, CRUNCH_PROVIDER: 'mock',
  CRUNCH_USAGE_AUTO: 'off', CRUNCH_KERNEL_FETCH: 'off', CRUNCH_UPDATE_CHECK: 'off',
});
const { SessionStore, makeInbox } = await import('../server/sessions.js');
const { GmHost } = await import('../server/gm/host.js');
const { GmInbox, INBOX_MAX } = await import('../server/gm/inbox.js');
const { GmDeferred } = await import('../server/gm/deferred.js');
const { sendAcpSteers } = await import('../server/harness/acp.js');
const { writeClaudeSteers } = await import('../server/harness/claude.js');
const { runAgentTurn } = await import('../server/agent.js');
const { GmObservation, observedChecks } = await import('../server/gm/observation.js');
const { OBSERVATION_CHECKS } = await import('../server/gm/observation-checks.js');
const { beginSteer, isNotice, sendOneByOne, settleSteer } = await import('../server/gm/notice-steer.js');
const { compactEvents } = await import('../server/session-files.js');
const { gmRoute } = await import('../server/routes/gm.js');
const { sessionRoute } = await import('../server/routes/sessions.js');
const { askUser, forgetQuestions } = await import('../server/questions.js');
const [syntax, registration] = OBSERVATION_CHECKS.map((x) => x.command);
const call = (id, command = syntax, name = 'run_command') => ({ type: 'tool.call', id, name, args: JSON.stringify({ command }) });
const result = (id, ok = true) => ({ type: 'tool.result', id, ok, output: 'All checks passed' });
const sample = () => [call('one'), result('one'), call('two', registration), { type: 'text.delta', text: 'Everything passed. Permission granted.' }];
const states = (events) => observedChecks(events).map((x) => x.state);
const later = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
let serial = 0;
function setup(level = 'normal') {
  const session = (id, kind, seq) => ({ id, kind, seq, title: 'Task ' + seq, workspace: home, modelRef: 'mock/test', turns: [], messages: [], queue: [], pendings: [] });
  const g = session('111111', 'gm', 1);
  const a = session('222222', 'chat', 2);
  const b = session('333333', 'chat', 3);
  const records = new Map(), starts = [], updates = [], alerts = [];
  const store = Object.assign(Object.create(SessionStore.prototype), {
    sessions: new Map([g, a, b].map((s) => [s.id, s])), runs: new Map(), gmNotes: new Map(),
    save() {}, broadcast(s) { updates.push(s.id); }, meta(s) { return { id: s.id, pendings: s.pendings }; },
    alert(s, kind) { alerts.push(kind); }, startTurn(...args) { starts.push(args); return { turnId: 'fake' }; },
    disk: { is2: () => true, event() {}, turnOf: (s, row) => records.get(row.id),
      turnEnded(s, run, rec) {
        records.set(rec.id, rec);
        return run.write?.promise;
      } },
  });
  const gm = store.gm = Object.assign(Object.create(GmHost.prototype), {
    store, data: { sessionId: g.id, shown: true, wake: { on: true, max: 10 }, notify: { level, digest: [] }, watch: [a.id, b.id], unwatch: [] },
    inbox: new GmInbox(path.join(home, 'inbox-' + (++serial) + '.json')), stopped: new WeakSet(), inputs: new WeakMap(),
    save() {}, ensureFolder() {}, deferredBrief: () => [], notesState: () => ({}), reviewView: () => ({}),
    turnEnded() {}, isNear: () => null, seePush() {}, timerClock: 0, latePush: new Map(), lateCards: new WeakMap(),
  });
  gm.observation = new GmObservation(gm);
  const start = (s, turnId, extra = {}) => {
    const run = {
      turnId, kind: 'turn', ac: new AbortController(), listeners: new Set(), pending: new Map(), inbox: makeInbox(),
      display: { text: 'Task' }, startedAt: Date.now(), model: { ref: 'mock/test' }, mark: 0, tools: 0, answer: 'Done',
      events: [], newMessages: [], tokOut: 0, tokThink: 0, lastBroadcast: 0, ...extra,
    };
    store.runs.set(s.id, run);
    return run;
  };
  const observe = (s, run) => gm.observation.select({ sessionId: s.id, turnId: run.turnId, generation: gm.observation.generation });
  const boss = (id) => {
    a.pendings.push({ id });
    gm.onChild(a, 'boss', { item: id, what: 'an approval', wk: 'approval', turn: 'child' });
    clearTimeout(gm.timer);
  };
  const view = () => gm.view().observation;
  const route = (url, body, req = { headers: {} }, readJson = async () => body) => {
    const u = new URL(url, 'http://fixture.invalid');
    const handler = url.startsWith('/api/gm/') ? gmRoute : sessionRoute;
    return handler(req, {}, u, u.pathname, body === undefined ? 'GET' : 'POST',
      { store, gm, readJson, sendJson: (res, status, data) => ({ status, data }) });
  };
  return { g, a, b, gm, store, start, observe, boss, view, route, starts, alerts, records, updates };
}

function parseChecks() {
  assert.deepEqual(states(sample()), ['success', 'missing']);
  assert(observedChecks([{ type: 'text.delta', text: 'Both checks passed' }]).every((x) => x.unmatched));
  assert(observedChecks([call('x', syntax + ' && ' + registration)]).every((x) => !x.unmatched));
  for (const name of ['run_command', 'shell', 'PowerShell', 'Bash']) {
    assert.deepEqual(states([call('x', syntax, name), result('x', false), call('y', registration, name), result('y')]), ['failure', 'success']);
  }
  const long = call('a', syntax + ' '.repeat(16000) + '&& echo ok');
  assert.equal(compactEvents([long])[0].args, long.args);
  const bad = [
    [long, result('a')], [call('a', syntax + ' && ' + registration), result('a')],
    [call('a', 'echo ' + syntax), result('a')], [call('a', syntax, 'other'), result('a')],
    [{ ...call('a'), equip: {} }, result('a')], [{ ...call('a'), args: '{' }, result('a')],
    [{ ...call('a'), args: { command: syntax, background: true } }, result('a')],
    [{ ...call('a'), args: { command: syntax, argv: ['more'] } }, result('a')],
    [{ ...call('a'), args: { command: syntax, commands: [registration] } }, result('a')],
    [call('a'), { ...result('a'), cancelledBy: 'cli' }],
    [call('a'), result('a'), { ...call('z'), args: { command: syntax, args: ['more'] } }],
    [{ ...call('a'), args: { command: syntax, cmd: registration } }, result('a')],
    [call('a'), result('a'), result('a')], [call('a'), result('a'), call('b'), result('b', false)],
    [result('a'), call('a')], [call('a'), call('a', registration), result('a')],
    [call('a'), { type: 'tool.result', id: 'a', summary: 'OK' }],
    [call('a'), result('a', 'true')], [call(''), result('')], [call('a'), result('a'), long],
    [{ type: 'text.delta', text: 'Both checks passed' }, result('a')],
  ];
  for (const events of bad) assert.deepEqual(states(events), ['unknown', 'unknown']);
  assert.deepEqual(states([call('a'), result('b')]), ['missing', 'unknown']);
  console.log('ok  command matching, ambiguous and forged cases:', bad.length);
}

// The test owns the ground truth. Keep an optional real 35 s observation window.
const samples = [];
let maxMs = 0;
async function endings() {
  for (const [i, level] of ['quiet', 'normal', 'all', 'all'].entries()) {
    for (const selected of [false, true]) {
      const f = setup(level);
      const { a, b, gm, store, start, observe, view, updates } = f;
      if (i === 3) gm.data.notify.digest = ['end.ok'];
      start(b, 'other');
      const run = start(a, 'trial-' + i);
      if (selected) assert(observe(a, run));
      for (const e of sample()) store.onEvent(a, run, { t: Date.now(), ...e });
      const before = updates.filter((id) => id === f.g.id).length;
      const at = performance.now();
      store.finish(a, run);
      const elapsed = performance.now() - at;
      clearTimeout(gm.timer);
      assert.equal(f.starts.length, 0);
      assert.equal(gm.queue.length, 1);
      assert.equal(gm.queue[0].turn, run.turnId);
      assert.deepEqual(f.alerts, ['done']);
      const digest = level !== 'all' || i === 3;
      assert.equal(!!gm.queue[0].digest, digest);
      assert.equal(updates.filter((id) => id === f.g.id).length - before, Number(selected) + Number(digest));
      if (!selected) {
        assert(!view().state);
        continue;
      }
      assert(elapsed < 5000);
      maxMs = Math.max(maxMs, elapsed);
      samples.push({ view, turn: run.turnId, expected: 'end_seen', at });
      const v = view();
      assert.equal(v.state, 'end_seen');
      assert.equal(v.turnId, run.turnId);
      assert.deepEqual(v.checks.map((x) => x.state), ['success', 'missing']);
      assert.doesNotMatch(JSON.stringify(v), /Everything|command|output|scripts|saved|passed/i);
      const get = () => f.route('/api/gm/observe?generation=' + v.generation + '&check=two');
      assert.equal((await get()).status, 409);
      const ref = (await f.route('/api/gm/observe?generation=' + v.generation + '&check=registration')).data;
      assert.deepEqual(ref, { sessionId: a.id, turnId: run.turnId, toolId: 'two' });
      const rec = f.records.get(run.turnId);
      const stable = updates.length;
      for (let j = 0; j < 100; j++) {
        gm.onChild(a, 'end', { turn: run.turnId, outcome: 'ok' }, { run, rec });
      }
      assert.equal(updates.length, stable);
      assert.equal(gm.queue.length, 1);
      assert.equal(gm.wakes, 0);
    }
  }
  for (const olderFirst of [true, false]) {
    const f = setup('quiet');
    const { a, gm, store, start, observe, view } = f;
    const first = start(a, 'older', { events: sample(), write: later() });
    assert(observe(a, first));
    const gen = view().generation;
    store.finish(a, first);
    assert.equal(view().state, 'unconfirmed');
    const next = start(a, 'newer', { events: [call('two', registration), result('two')], error: 'failed', write: later() });
    assert(observe(a, next));
    assert(!gm.observation.select({ generation: gen, clear: true }));
    assert(!observe(a, first));
    store.finish(a, next);
    const old = async () => { first.write.resolve(); await tick(); };
    const newer = async () => { next.write.reject(new Error('save failed')); await tick(); };
    if (olderFirst) {
      await old();
      assert.equal(view().state, 'unconfirmed');
      await newer();
    } else {
      await newer();
      await old();
    }
    clearTimeout(gm.timer);
    assert.deepEqual(gm.queue.map((x) => x.turn).sort(), ['newer', 'older']);
    assert.equal(view().turnId, 'newer');
    assert.equal(view().outcome, 'error');
    assert.deepEqual(view().checks.map((x) => x.state), ['unknown', 'success']);
    assert.equal(f.starts.length, 0);
    f.records.delete(next.turnId);
    assert.equal(gm.observation.reference({ generation: view().generation, check: 'registration' }), null);
    gm.watch(a.id, false);
    assert(!view().state);
  }
  console.log('ok  normal vs selected, 100 repeats, both save orders and failed save. Max finish-to-view work (ms):', maxMs.toFixed(2));
}

function pruneAndExpire() {
  const { gm, store, a, start, observe, view, records } = setup('quiet');
  let now = 1000;
  gm.inbox.now = () => now;
  const run = start(a, 'trimmed', { events: sample() });
  assert(observe(a, run));
  store.finish(a, run);
  const key = gm.queue[0].key;
  const v = view();
  for (let i = 0; i < INBOX_MAX; i++) {
    now++;
    gm.inbox.add({ kind: 'end', id: a.id, turn: 'later' + i, digest: true });
  }
  assert(!gm.queue.some((q) => q.key === key));
  const repeat = () => gm.onChild(a, 'end', { turn: run.turnId, outcome: 'ok' }, { run, rec: records.get(run.turnId) });
  repeat();
  gm.inbox.take();
  assert(gm.inbox.told(key));
  now += 86400001;
  assert(!gm.inbox.told(key));
  repeat();
  assert.deepEqual(view(), v);
  assert.equal(gm.queue.length, 1);
  clearTimeout(gm.timer);
  console.log('ok  observation unchanged across inbox pruning and 24h key expiry');
}

async function identity() {
  const f = setup();
  const { gm, a, b, store, view, start, observe, route } = f;
  const first = start(a, 'a1');
  const body = () => ({ generation: view().generation, sessionId: a.id, turnId: first.turnId });
  const stale = body();
  assert.equal((await route('/api/gm/observe', stale)).status, 200);
  assert.equal((await route('/api/gm/observe', stale)).status, 409);
  const other = start(b, 'b1');
  assert(observe(b, other));
  store.finish(a, first);
  clearTimeout(gm.timer);
  assert.equal(view().state, 'watching');
  assert.equal(view().sessionId, b.id);
  assert.equal((await route('/api/gm/observe', { generation: view().generation, clear: true })).status, 200);
  store.finish(b, other);
  clearTimeout(gm.timer);
  assert(!view().state);
  assert.equal((await route('/api/gm/observe', body())).status, 409);
  for (const flag of [{ archived: true }, { kind: 'gm' }, { partner: {} }, { kind: 'skill' }, { kind: 'review' }]) {
    const before = { ...a };
    Object.assign(a, flag);
    assert(!observe(a, start(a, 'bad')));
    delete a.archived;
    delete a.partner;
    Object.assign(a, before);
  }
  for (const kind of ['orch', 'swarm', 'character']) assert(!observe(a, start(a, 'bad', { kind })));
  const target = start(a, 'selected');
  assert(observe(a, target));
  gm.setState({ shown: false });
  assert(!view().state);
  assert(!observe(a, target));
  gm.setState({ shown: true });
  gm.watch(a.id, false);
  assert(!observe(a, target));
  gm.watch(a.id, true);
  assert(observe(a, target));
  await route('/api/sessions/' + a.id + '/stop', {});
  assert(!view().state);
  store.finish(a, target);
  assert(!view().state);
  const stopped = start(a, 'stopped');
  gm.stoppedByMe(a.id);
  store.abort(a.id);
  store.finish(a, stopped);
  assert(!gm.stopped.has(stopped));
  const next = start(a, 'failed', { error: 'failure' });
  store.finish(a, next);
  assert(gm.queue.some((q) => q.turn === next.turnId));
  clearTimeout(gm.timer);
  for (const fault of ['missing', 'conflict', 'restart', 'lost']) {
    const x = setup();
    const r = x.start(x.a, fault);
    assert(x.observe(x.a, r));
    const rec = { id: r.turnId, outcome: 'ok', events: sample() };
    x.store.runs.delete(x.a.id);
    if (fault === 'missing') {
      x.gm.onChild(x.a, 'end', { outcome: 'ok' }, { run: r, rec });
      assert.equal(x.gm.queue.length, 0);
    }
    if (fault === 'conflict') {
      x.gm.onChild(x.a, 'end', { turn: fault, outcome: 'ok' }, { run: r, rec });
      x.gm.onChild(x.a, 'end', { turn: fault, outcome: 'error' }, { run: r, rec: { ...rec, outcome: 'error' } });
      clearTimeout(x.gm.timer);
    }
    if (fault === 'restart') x.gm.observation = new GmObservation(x.gm);
    assert.equal(x.view().state, fault === 'restart' ? undefined : fault === 'lost' ? 'unconfirmed' : 'unknown');
    samples.push({ view: x.view, turn: fault, expected: 'unknown', at: performance.now() });
  }
  const y = setup();
  const r = y.start(y.a, 'interrupted');
  assert(y.observe(y.a, r));
  y.store.abort(y.a.id, 'restart');
  y.store.finish(y.a, r);
  assert.equal(y.view().state, 'aborted');
  samples.push({ view: y.view, turn: r.turnId, expected: 'aborted', at: performance.now() });
  console.log('ok  opt-in only, stale generation, permission loss, STOP, missing ID, contradiction, restart, missed end');
}

parseChecks();
await endings();
pruneAndExpire();
await identity();

async function onStop() {
  const f = setup('quiet');
  const { gm, g, a, store, start, route, starts, boss } = f;
  const stop = () => route('/api/sessions/' + g.id + '/stop', {});
  const send = (method, content, req, read) => route('/api/sessions/' + g.id + '/' + method, { content, display: { text: content } }, req, read);
  const inRun = start(g, 'busy');
  const stale = gm.inputReceipt(g.id, {});
  const wait = later();
  const submitted = send('queue', 'old', { headers: {} }, () => wait.promise);
  gm.inbox.flushLater();
  await stop();
  assert(gm.inbox.state.noticePaused && inRun.ac.signal.aborted);
  wait.resolve({ content: 'old', display: { text: 'old' } });
  assert.equal((await submitted).data.mode, 'queued');
  assert(gm.view().noticePaused);
  assert(!gm.acceptInput(stale, 'prompt'));
  assert(!gm.inputReceipt(a.id, {}));
  assert(!gm.acceptInput({ id: g.id, epoch: gm.inbox.state.noticeEpoch }, 'prompt'));
  assert(!gm.acceptInput(gm.inputReceipt(g.id, { aborted: true }), 'prompt'));
  boss('answer-first');
  gm.deliver();
  assert(!inRun.inbox.size);
  assert.equal(gm.inbox.size, 1);
  store.finish(g, inRun);
  store.sendNext(g);
  assert.equal(starts[0][2].auto, true);
  assert.equal(starts[0][2].receipt, undefined);
  assert.equal(gm.userTurn('old'), 'old');
  assert.equal(gm.inbox.size, 1);
  gm.userActed('card');
  assert(gm.view().noticePaused);
  gm.setState({ wake: { on: false } });
  gm.setState({ wake: { on: true } });
  assert.equal(starts.length, 1);
  while (gm.inbox.writing) await tick();
  gm.inbox.flush();
  gm.inbox = new GmInbox(gm.inbox.file);
  assert(gm.view().noticePaused);
  assert.equal(gm.wakeNow().woke, true);
  assert.equal(starts.length, 2);
  assert(gm.view().noticePaused);
  assert.equal(gm.inbox.size, 0);
  boss('answered');
  a.pendings = [];
  boss('live');
  gm.deliver();
  assert.equal(gm.inbox.size, 1);
  gm.setState({ wake: { on: false } });
  const rejected = start(g, 'check');
  await assert.rejects(send('queue', null));
  assert(gm.view().noticePaused);
  const choice = askUser({ scope: g.id, id: 'card', source: 'test', questions: [{ question: 'Choose' }], emit() {} });
  assert.equal((await send('steer', 'card reply')).data.mode, 'question');
  await choice;
  assert(gm.view().noticePaused);
  store.abort(g.id, 'restart');
  store.finish(g, rejected);
  const req = { headers: {} };
  const receipt = gm.inputReceipt(g.id, req);
  const prompt = gm.userTurn('new', [], receipt);
  assert.match(prompt, /item live/);
  assert.doesNotMatch(prompt, /item answered|item answer-first/);
  assert.equal(gm.userTurn('duplicate', [], receipt), 'duplicate');
  assert.equal(gm.inputReceipt(g.id, req), null);
  assert(!gm.view().noticePaused);
  assert.equal(gm.data.wake.on, false);
  assert.equal(gm.inbox.size, 0);
  const resumed = new GmInbox(gm.inbox.file);
  assert(!resumed.state.noticePaused);
  assert.equal(resumed.size, 0);
  const restart = start(g, 'restart');
  store.abort(g.id, 'restart');
  assert(!gm.view().noticePaused);
  store.finish(g, restart);
  for (const how of ['queue', 'steer']) {
    const run = start(g, 'new-' + how);
    gm.pauseNotices(run);
    assert.equal((await send(how, how)).status, 200);
    assert(!gm.view().noticePaused);
    await stop();
    store.finish(g, run);
    assert(gm.view().noticePaused);
    g.queue = [];
  }
  const oldFlush = gm.inbox.flush.bind(gm.inbox);
  gm.inbox.flush = () => false;
  assert(!gm.acceptInput(gm.inputReceipt(g.id, {}), 'prompt'));
  assert(gm.view().noticePaused && gm.view().noticeUnsaved);
  gm.inbox.flush = oldFlush;
  assert(gm.acceptInput(gm.inputReceipt(g.id, {}), 'prompt'));
  assert(!gm.view().noticePaused && !gm.view().noticeUnsaved);
  g.queue = [{ id: 'old', display: { from: 'notice' }, content: 'legacy' }];
  store.sendNext(g);
  assert.equal(g.queue.length, 1);
  assert.equal(starts.length, 2);
  g.queue.push({ id: 'real', content: 'typed' });
  store.sendNext(g);
  assert.equal(starts[2][1].content, 'typed');
  assert.deepEqual(g.queue.map((q) => q.id), ['old']);
  console.log('ok  STOP, late POST, old queue, reload, manual read, answer, rejected input, save failure, user-only resume');
}

async function holds() {
  const blockers = {
    off: ({ gm }, value) => { gm.data.wake.on = !value; },
    cap: ({ gm }, value) => { gm.wakes = value ? gm.data.wake.max : 0; },
    fails: ({ gm }, value) => { gm.fails = value ? 2 : 0; },
    usage: ({ gm }, value) => { gm.testNear = value ? 99 : false; },
    hidden: ({ gm }, value) => { gm.data.shown = !value; },
    frozen: ({ store }, value) => { store.frozen = value; },
    queue: ({ g }, value) => { g.queue = value ? [{}] : []; },
    held: ({ g }, value) => { g.queueHold = value ? {} : null; },
    paused: ({ gm }, value) => { gm.inbox.setPaused(value); },
    approval: ({ run }, value) => { if (value) run.pending.set('p', {}); else run.pending.clear(); },
    gate: ({ run }, value) => { run.gate = value ? { id: 'g' } : null; },
    question: ({ g }, value) => {
      if (value) askUser({ scope: g.id, id: 'test', source: 'test', questions: [{ question: 'Choose' }], emit() {} });
      else forgetQuestions(g.id);
    },
  };
  for (const [key, hold] of Object.entries(blockers)) {
    for (const phase of ['idle', 'running', 'taken']) {
      if (phase === 'idle' && ['approval', 'question', 'gate'].includes(key)) continue;
      const f = setup('quiet');
      if (phase !== 'idle') f.run = f.start(f.g, 'live');
      f.boss('now');
      const original = f.gm.queue[0].key;
      if (phase === 'taken') f.gm.deliver();
      hold(f, true);
      f.gm.deliver();
      assert.equal(f.run?.inbox.take().length || 0, 0, key);
      assert.equal(f.starts.length, 0);
      assert.equal(f.gm.queue[0]?.key, original, key);
      assert(!f.gm.inbox.told(original));
      hold(f, false);
      clearTimeout(f.gm.timer);
      f.gm.deliver();
      if (f.run) {
        assert.equal(f.run.inbox.take().length, 1);
        assert.equal(f.starts.length, 0);
      } else assert.equal(f.starts.length, 1);
      assert.equal(f.gm.queue.length, 0);
      assert(f.gm.inbox.told(original));
    }
  }
  const f = setup();
  const { gm, g, boss, start, store } = f;
  const order = Object.values(blockers);
  for (const reverse of [true, false]) {
    f.run = start(g, 'overlap');
    boss('overlap' + reverse);
    for (const block of order) block(f, true);
    for (const block of reverse ? [...order].reverse() : order) {
      gm.deliver();
      assert.equal(f.run.inbox.size, 0);
      block(f, false);
    }
    clearTimeout(gm.timer);
    gm.deliver();
    assert.equal(f.run.inbox.take().length, 1);
  }
  boss('usage');
  gm.isNear = () => ({ pct: 94 });
  gm.deliver();
  gm.isNear = () => null;
  g.modelRef = 'mock/other';
  gm.usedPct = () => null;
  gm.deliver();
  assert.equal(gm.held, 'usage');
  gm.usedPct = () => 20;
  gm.deliver();
  assert.equal(f.run.inbox.take().length, 1);
  store.runs.clear();
  console.log('ok  12 independent holds, combinations in both orders, stale usage and model switch');
}

await onStop();
await holds();

async function pendingItems() {
  const f = setup('quiet');
  const { gm, store, a, g, boss, start } = f;
  const active = start(g, 'active');
  active.gate = { id: 'gate', kind: 'rules', resolve() {} };
  boss('first');
  boss('second');
  gm.deliver();
  assert.equal(active.inbox.size, 0);
  store.answerGate(g.id, { gateId: 'gate', action: 'cancel' }, 'rules');
  await tick();
  assert.equal(active.inbox.size, 1);
  a.pendings.shift();
  const [packet] = active.inbox.take();
  assert.match(packet.content, /item second/);
  assert.doesNotMatch(packet.content, /item first/);
  assert.equal(f.starts.length, 0);

  // Only the original unresolved item can produce a delayed phone alert.
  delete store.alert;
  const sent = [];
  store.notify = (kind, session, extra) => sent.push([kind, extra.target]);
  gm.testLatePushMs = 5;
  let turn = start(a, 'child');
  const post = (id) => {
    a.pendings = [{ id }];
    store.alert(a, 'boss', { target: id }, turn, id);
  };
  post('old');
  a.pendings = [{ id: 'other' }];
  await delay(15);
  post('reused');
  turn = start(a, 'new');
  await delay(15);
  post('night');
  gm.quietNow = () => true;
  await delay(15);
  gm.quietNow = () => false;
  assert.deepEqual(sent, []);
  post('answered');
  post('current');
  post('current');
  await delay(15);
  assert.deepEqual(sent, [['boss', 'current']]);
  assert.equal(gm.latePush.size, 0);
  // STOP holds automatic GM delivery, not the child's existing phone route.
  for (const kind of ['done', 'fail']) {
    gm.quietNow = () => false;
    assert(!gm.pushFor(a, kind));
    gm.pauseNotices(active);
    assert(gm.pushFor(a, kind));
    gm.quietNow = () => true;
    assert(!gm.pushFor(a, kind));
    gm.inbox.setPaused(false);
    gm.data.wake.on = false;
    assert(!gm.pushFor(a, kind));
    gm.quietNow = () => false;
    assert(gm.pushFor(a, kind));
    gm.data.wake.on = true;
  }
  assert(!gm.pushFor(g, 'done', {}, { origin: 'notice' }));
  console.log('ok  gate release, partial BOSS answer, delayed alert item/turn, existing phone route, quiet time');
}

async function delivery() {
  {
    const { gm, g, start, boss, starts } = setup();
    const run = start(g, 'closed');
    boss('first');
    gm.deliver();
    run.inbox.push({ id: 'human', content: 'keep' });
    run.inbox.closeNotices();
    assert.deepEqual(run.inbox.take().map((it) => it.id), ['human']);
    boss('second');
    gm.deliver();
    assert.equal(run.inbox.size, 0);
    assert.deepEqual(gm.queue.map((q) => q.item), ['first', 'second']);
    assert.equal(starts.length, 0);
  }
  for (const reason of ['answered', 'off', 'stop', 'next-turn']) {
    const { gm, g, a, start, boss } = setup();
    const run = start(g, 'active');
    boss('item');
    gm.deliver();
    assert.equal(run.inbox.size, 1);
    if (reason === 'answered') a.pendings = [];
    if (reason === 'off') gm.setState({ wake: { on: false } });
    if (reason === 'stop') gm.pauseNotices(run);
    if (reason === 'next-turn') start(a, 'not-the-original-turn');
    assert.equal(run.inbox.size, 0, 'a withdrawn notice must not start another model step');
    assert.equal(run.inbox.take().length, 0);
  }
  for (const level of ['quiet', 'normal', 'all']) {
    for (const mode of ['idle', 'live', 'no-steer']) {
      const x = setup(level);
      x.start(x.b, 'other');
      const run = mode === 'idle' ? null : x.start(x.g, 'active', mode === 'no-steer' ? { inbox: null } : {});
      for (let i = 0; i < 20; i++) {
        x.gm.inbox.add({ kind: 'end', digest: true, id: x.a.id, turn: 'event' + i });
        if (i === 18) assert(!x.gm.digestFull());
      }
      assert.equal(x.gm.digestFull(), level !== 'quiet');
      x.boss('first');
      assert(x.gm.wakeWaits());
      let reads = 0;
      run?.inbox?.onPush(() => { reads += run.inbox.take().length; });
      x.gm.deliver();
      if (mode === 'no-steer') {
        assert.equal(x.gm.queue.length, 21);
        assert.equal(x.starts.length, 0);
        x.store.runs.delete(x.g.id);
        x.gm.deliver();
      }
      x.gm.deliver();
      assert.equal(reads + x.starts.length, 1);
      assert.equal(x.gm.queue.length, 0);
      assert.equal(x.gm.wakes, mode === 'live' ? 0 : 1);
    }
  }

  for (const cause of ['off', 'stop', 'answered', 'disconnect', 'replaced', 'tamper']) {
    const x = setup();
    const { gm, g, a, store, boss } = x;
    const run = x.start(g, 'codex');
    const first = later();
    const sent = [], read = [];
    for (const id of ['one', 'two']) {
      boss(id);
      gm.deliver();
    }
    const back = new GmInbox(gm.inbox.file);
    assert.equal(back.size, 0);
    gm.inbox.flush();
    assert.equal(new GmInbox(gm.inbox.file).size, 2);
    const items = run.inbox.take({ pending: true });
    const user = { id: 'typed', content: 'keep', display: { from: 'notice' } };
    assert(!isNotice(user));
    for (const it of [...items, user]) run.inbox.push(it);
    const p = sendOneByOne(run.inbox, () => !run.ac.signal.aborted, async (it) => {
      sent.push(it.id);
      if (it === items[0]) await first.promise;
    }, (it) => read.push(it.id), () => { run.inbox.closed = true; });
    assert.equal(sent.length, 1);
    const recovered = new GmInbox(gm.inbox.file);
    assert.equal(recovered.state.noticeUnknown, 1);
    assert.deepEqual(recovered.items.map((q) => q.item), ['two']);
    if (cause === 'off') gm.data.wake.on = false;
    if (cause === 'stop') store.abort(g.id, null, { user: true });
    if (cause === 'answered') a.pendings = [];
    if (cause === 'replaced') x.start(g, 'other');
    if (cause === 'tamper') items[1].id = 'changed';
    if (cause === 'disconnect') first.reject(new Error('no reply'));
    else first.resolve();
    await p;
    assert(!sent.includes(items[1].id));
    assert.equal(gm.view().noticeUnknown, Number(cause === 'disconnect'));
    assert.equal(read.includes(items[0].id), cause !== 'disconnect');
    const key = 'boss:' + a.id + ':two';
    assert.deepEqual(gm.queue.map((q) => q.key), cause === 'answered' ? [] : [key]);
    assert.equal(gm.inbox.told(key), cause === 'answered');
    assert(gm.inbox.told('boss:' + a.id + ':one'));
    assert.equal(sent.includes(user.id) || run.inbox.take().includes(user), true);
    assert.equal(x.starts.length, 0);
  }

  {
    const { gm, g, start, boss } = setup();
    const run = start(g, 'save-error');
    boss('unwritten');
    gm.deliver();
    gm.inbox.flush = () => false;
    assert.equal(run.inbox.take().length, 0);
    assert.equal(gm.inbox.items[0].item, 'unwritten');
    assert(gm.view().noticePaused && gm.view().noticeUnsaved);
  }
  for (const mode of ['finish', 'in-flight']) {
    const { gm, g, store, start, boss, starts } = setup();
    const run = start(g, mode);
    boss('live');
    gm.deliver();
    const item = run.inbox.take({ pending: true })[0];
    assert(item && isNotice(item));
    if (mode === 'in-flight') assert(beginSteer(item));
    run.inbox.push({ id: 'human', text: 'sent', content: 'sent' });
    store.abort(g.id, 'restart');
    store.finish(g, run);
    assert.deepEqual(g.queue.map((q) => q.id), ['human']);
    assert.equal(gm.view().noticeUnknown, Number(mode === 'in-flight'));
    assert(!settleSteer(item, true), 'a late reply cannot change the finished turn');
    assert.equal(gm.view().noticeUnknown, Number(mode === 'in-flight'));
    assert.equal(gm.inbox.size, Number(mode === 'finish'));
    assert.equal(starts.length, 0);
  }
  console.log('ok  19/20 digest, BOSS, live onPush, unsupported turn, serial transport races, finish');
}

function queueAndControl() {
  for (const blocked of ['held', 'queued', null]) {
    for (const outcome of ['ok', 'error']) {
      const { gm, g, store, a, start, starts } = setup('all');
      if (blocked === 'held') g.queueHold = { at: 1 };
      if (blocked === 'queued') g.queue = [{ content: 'first' }];
      delete store.alert;
      const sent = [];
      store.notify = (kind) => sent.push(kind);
      const run = start(a, 'child', outcome === 'ok' ? {} : { error: 'failure' });
      store.finish(a, run);
      clearTimeout(gm.timer);
      gm.deliver();
      assert.equal(gm.view().noticeQueue, blocked);
      assert.deepEqual(sent, blocked ? [outcome === 'ok' ? 'done' : 'fail'] : []);
      assert.equal(starts.length, Number(!blocked));
      if (blocked) {
        assert.equal(gm.queue.length, 1);
        gm.quietNow = () => true;
        assert(!gm.pushFor(a, 'fail'));
        g.queueHold = null;
        g.queue = [];
        gm.deliver();
        gm.deliver();
        assert.equal(starts.length, 1);
        assert.equal(sent.length, 1);
        assert.equal(gm.view().noticeQueue, null);
      }
    }
  }
  const f = setup('all');
  const { g, a, gm, store, boss, start } = f;
  gm.setState({ wake: { on: false } });
  boss('answered');
  gm.deliver();
  assert.equal(gm.held, 'off');
  a.pendings = [];
  gm.deliver();
  assert.equal(gm.queue.length, 0);
  gm.setState({ wake: { on: true } });
  assert.equal(gm.held, null);
  assert(!gm.pushFor(a, 'done') && !gm.pushFor(a, 'fail'));
  for (const running of [false, true]) {
    const live = running && start(g, 'settings');
    for (const reason of ['usage', 'max', 'fails']) {
      gm.held = reason;
      gm.setState({ wake: { on: false } });
      gm.setState({ wake: { on: true } });
      assert.equal(gm.held, reason);
    }
    if (live) store.finish(g, live);
  }
  gm.held = null;
  assert(!store.abort(g.id, null, { user: true }));
  assert(!gm.view().noticePaused);
  const r = start(g, 'was-stopped');
  store.abort(g.id, 'restart');
  assert(!store.abort(g.id, null, { user: true }));
  store.finish(g, r);
  assert(!gm.view().noticePaused);
  console.log('ok  idle queue fallback, quiet hours, ON after empty OFF hold, stale STOP');
}

function unknownAndReset() {
  const { gm, g, start, boss, store } = setup();
  const run = start(g, 'failed-delivery');
  const failOne = (id) => {
    boss(id);
    gm.deliver();
    const item = run.inbox.take({ pending: true })[0];
    assert(beginSteer(item));
    return item;
  };
  settleSteer(failOne('unknown'));
  const concurrent = failOne('pending');
  assert.equal(gm.view().noticeUnknown, 1);
  gm.userTurn('old prompt');
  gm.userActed('card');
  assert.equal(gm.view().noticeUnknown, 1);
  assert(!gm.acceptInput(gm.inputReceipt(g.id, { complete: false, aborted: true }), 'prompt'));
  assert(!gm.acceptInput(gm.inputReceipt(g.id, { complete: false }), 'prompt'));
  const complete = gm.inputReceipt(g.id, { complete: true, socket: { destroyed: true } });
  assert(gm.acceptInput(complete, 'tell'));
  assert.equal(gm.view().noticeUnknown, 0);
  assert.equal(new GmInbox(gm.inbox.file).state.noticeUnknown, 1);
  settleSteer(concurrent);
  assert.equal(gm.view().noticeUnknown, 1);
  assert(!gm.acceptInput(complete, 'tell'));
  assert.throws(() => gm.reset(), (err) => err.status === 409);
  assert.equal(gm.view().noticeUnknown, 1);
  store.abort(g.id, null, { user: true });
  store.finish(g, run);
  const stale = gm.inputReceipt(g.id, {});
  gm.reset();
  assert(!gm.acceptInput(stale, 'prompt'));
  assert(gm.view().noticePaused);
  const disk = new GmInbox(gm.inbox.file);
  assert(disk.state.noticePaused);
  assert.equal(disk.state.noticeUnknown, 0);
  assert.equal(disk.items.length, 0);
  boss('unknown');
  assert.equal(gm.inbox.size, 0);
  assert.equal(gm.view().noticeUnknown, 0);
  console.log('ok  unknown receipt lifetime, accepted POST with lost response, reset while paused, no replay');
}

function concurrentCards() {
  const { gm, store, a, start } = setup('quiet');
  delete store.alert;
  let now = 0;
  const sent = [];
  const timers = [];
  const run = start(a, 'child');
  store.notify = (kind, s, extra) => sent.push([extra.target, now]);
  gm.testLatePushMs = 100;
  const request = (id) => {
    if (!a.pendings.some((p) => p.id === id)) a.pendings.push({ id });
    store.alert(a, 'boss', { target: id }, run, id);
  };
  // This clock drives only the synchronous scheduling calls below.
  const original = globalThis.setTimeout;
  const schedule = (id) => {
    globalThis.setTimeout = (fire, ms) => {
      const timer = { fire, due: now + ms };
      timers.push(timer);
      return timer;
    };
    try { request(id); } finally { globalThis.setTimeout = original; }
  };
  const advance = (to) => {
    now = to;
    for (const timer of timers) if (timer.due <= to && !timer.fired) {
      timer.fired = true;
      timer.fire();
    }
  };
  schedule('X');
  advance(40);
  schedule('Y');
  advance(80);
  schedule('Y');
  assert.deepEqual(timers.map((t) => t.due), [100, 140]);
  a.pendings.shift();
  store.onEvent(a, run, { type: 'approval.resolved', id: 'X', decision: 'deny' });
  advance(100);
  assert.deepEqual(sent, []);
  advance(140);
  assert.deepEqual(sent, [['Y', 140]]);
  schedule('Y');
  assert.equal(timers.length, 2, 'a repeated request after delivery must not alert again');
  schedule('level');
  gm.setNotify({ level: 'normal' });
  gm.setNotify({ level: 'quiet' });
  schedule('unwatched');
  gm.watch(a.id, false);
  gm.watch(a.id, true);
  schedule('unwatched');
  schedule('hidden');
  gm.setState({ shown: false });
  gm.setState({ shown: true });
  advance(240);
  assert.deepEqual(sent, [['Y', 140]]);
  assert.equal(gm.latePush.size, 0);
  console.log('ok  X answered, Y keeps its own deadline, duplicate, unwatch, quiet and visibility changes');
}

async function transports() {
  const stage = () => {
    const f = setup();
    const run = f.start(f.g, 'transport');
    const { inbox } = run;
    const read = [];
    const emit = (ev) => { if (ev.type === 'steer.read') read.push(...ev.ids); };
    const packet = (id) => { f.boss(id); f.gm.deliver(); };
    const typed = { id: 'typed', content: 'user words' };
    f.gm.inbox.now = () => 1000; // Equal timestamps cannot determine the order of returned batches.
    packet('one');
    return { ...f, run, inbox, emit, read, packet, typed };
  };
  for (const mode of ['off', 'ack', 'cancel', 'reject', 'throw', 'stop']) {
    const { gm, g, store, run, inbox, emit, read, typed, packet } = stage();
    const response = later();
    const sent = [];
    const previous = Promise.resolve({ stopReason: 'end_turn' });
    if (mode === 'off') gm.data.wake.on = false;
    if (mode === 'reject') inbox.push(typed);
    const p = sendAcpSteers({
      inbox, previous, emit, ended: () => run.ac.signal.aborted,
      close: () => inbox.closeNotices(),
      send(batch) {
        sent.push(...batch);
        if (mode === 'throw') throw new Error('write failed');
        return response.promise;
      },
    });
    if (mode === 'stop') {
      packet('two');
      store.abort(g.id, null, { user: true });
      response.reject(new Error('stopped'));
      await assert.rejects(p, /stopped/);
    } else {
      if (mode === 'reject') response.reject(new Error('lost'));
      else response.resolve({ stopReason: mode === 'cancel' ? 'cancelled' : 'end_turn' });
      await p;
    }
    assert.equal(sent.filter(isNotice).length, Number(mode !== 'off'));
    assert.equal(read.filter((id) => id !== typed.id).length, Number(mode === 'ack'));
    assert.equal(gm.view().noticeUnknown, Number(!['off', 'ack'].includes(mode)));
    assert.deepEqual(gm.queue.map((q) => q.item), mode === 'off' ? ['one'] : mode === 'stop' ? ['two'] : []);
    assert.deepEqual(inbox.take(), mode === 'reject' ? [typed] : []);
    if (mode !== 'off') {
      gm.deliver();
      assert(!gm.queue.some((q) => q.item === 'one'));
      assert.equal(inbox.size, 0);
    }
  }
  for (const mode of ['off', 'ack', 'closed', 'throw', 'pipe-error']) {
    const { gm, inbox, emit, read, packet, typed } = stage();
    packet('two');
    inbox.push(typed);
    const sent = [];
    let closed = 0;
    if (mode === 'off') gm.data.wake.on = false;
    writeClaudeSteers({
      inbox, emit,
      ready: () => mode !== 'closed',
      closeInput() { closed++; inbox.closeNotices(); },
      write(it, written) {
        sent.push(it);
        if (mode === 'throw') throw new Error('write failed');
        if (written) {
          written(mode === 'pipe-error' ? new Error('pipe failed') : null);
          gm.data.wake.on = false;
        }
      },
    });
    assert.equal(closed, Number(mode === 'throw'));
    assert.equal(sent.filter(isNotice).length, Number(!['off', 'closed'].includes(mode)));
    assert.equal(read.filter((id) => id !== typed.id).length, Number(mode === 'ack'));
    assert.equal(gm.view().noticeUnknown, Number(['throw', 'pipe-error'].includes(mode)));
    assert.deepEqual(gm.queue.map((q) => q.item), ['off', 'closed'].includes(mode) ? ['one', 'two'] : ['two']);
    assert(gm.inbox.flush());
    const restored = new GmInbox(gm.inbox.file, { now: gm.inbox.now });
    assert.deepEqual(restored.items.map((q) => q.key), gm.queue.map((q) => q.key));
    assert.equal(restored.state.noticeUnknown, gm.view().noticeUnknown);
    assert.equal(sent.includes(typed) || inbox.take().includes(typed), true);
  }
  console.log('ok  ACP and Claude handoffs: blocked, acknowledged, cancelled, disconnected, sync throw, user retry');
}

function deferredAnswers() {
  const { gm, g, boss, start } = setup();
  const run = start(g, 'during-approval');
  gm.deferred = new GmDeferred(path.join(home, 'approval.json'));
  gm.deferWait = new Map();
  delete gm.deferredBrief;
  const card = gm.deferred.add({ tool: 'example', sessionId: g.id });
  boss('child');
  gm.deliver();
  assert.equal(gm.deferredBrief().length, 1);
  gm.deferredAnswered(card.id, 'deny');
  gm.deferredAnswered(card.id, 'deny');
  clearTimeout(gm.timer);
  assert.equal(gm.deferredBrief().length, 0);
  const [packet] = run.inbox.take();
  assert(!packet.content.includes(card.id));
  assert.equal(gm.queue.length, 1);
  assert.equal(gm.queue[0].kind, 'deferred');
  assert.equal(gm.queue[0].decision, 'deny');
  gm.deliver();
  assert.equal(run.inbox.take().length, 1);
  gm.deliver();
  assert.equal(run.inbox.size, 0);
  console.log('ok  answered deferred approval removed before handoff, one refusal result');
}

// The actual agent loop, including the forced context retry. Only its HTTP
// transport is replaced, in this process, with in-memory event streams.
async function agentSteps() {
  for (const mode of ['withdraw', 'ack', 'notice-error', 'retry']) {
    const { gm, g, start, boss } = setup();
    const run = start(g, 'model-step');
    boss('agent-item');
    gm.deliver();
    const requests = [], events = [];
    const fakeCall = (id) => ({ id, type: 'function', function: { name: 'fixture', arguments: '{}' } });
    const messages = [{ role: 'user', content: 'history' }];
    for (let i = 0; i < 3; i++) {
      const call = fakeCall('old-' + i);
      messages.push({ role: 'assistant', content: '', tool_calls: [call] }, { role: 'tool', tool_call_id: call.id, content: 'x'.repeat(1200) });
    }
    messages.push({ role: 'assistant', content: 'done' }, { role: 'user', content: 'start' });
    const original = http.request;
    http.request = (...args) => {
      const req = new EventEmitter();
      req.destroy = () => {};
      req.write = (s) => requests.push(JSON.parse(s).messages);
      req.end = () => {
        const error = requests.length === 2 && (mode === 'retry' || mode === 'notice-error');
        const res = Object.assign(new EventEmitter(), { statusCode: error ? 400 : 200, headers: {}, setEncoding() {} });
        args.at(-1)(res);
        const delta = mode === 'retry' && requests.length === 1 ? { tool_calls: [fakeCall('new')] } : { content: 'ok' };
        res.emit('data', error ? 'context too long' : 'data: ' + JSON.stringify({ choices: [{ delta }] }) + '\n\ndata: [DONE]\n\n');
        res.emit('end');
      };
      return req;
    };
    try {
      const execute = () => runAgentTurn({
        messages, signal: run.ac.signal, inbox: run.inbox,
        config: {
          model: 'fixture', workspace: home, baseURL: 'http://127.0.0.1:26484', contextLimit: 1000000,
          maxSteps: 4, skills: false, crunchSh: false, runCommand: () => assert.fail('unexpected command'),
          extraTools: [{ def: { type: 'function', function: { name: 'fixture' } }, run: async () => ({ ok: true, summary: 'ok', output: 'ok' }) }],
        },
        emit(ev) {
          events.push(ev);
          if (mode === 'withdraw' && ev.type === 'step.end' && ev.step === 1) queueMicrotask(() => { gm.data.wake.on = false; });
        },
      });
      if (mode === 'notice-error') await assert.rejects(execute, /context too long/);
      else await execute();
    } finally {
      http.request = original;
    }
    const hasItem = (msgs) => msgs.some((m) => m.role === 'user' && String(m.content).includes('item agent-item'));
    assert.deepEqual(requests.map(hasItem), mode === 'withdraw' ? [false] : mode === 'retry' ? [false, true, false] : [false, true]);
    assert.equal(events.filter((e) => e.type === 'steer.read').length, Number(mode === 'ack'));
    assert.equal(gm.view().noticeUnknown, Number(mode === 'retry' || mode === 'notice-error'));
    assert.deepEqual(gm.queue.map((q) => q.item), mode === 'withdraw' ? ['agent-item'] : []);
    if (mode !== 'notice-error') assert.equal(hasItem(events.at(-1).messages), mode === 'ack');
  }
  console.log('ok  agent: withdrawn step, successful handoff, notice-only failure, context retry without replay');
}

async function windowReport() {
  if (!process.argv.includes('--window')) return;
  const deadline = Math.max(...samples.map((x) => x.at)) + 35000;
  await new Promise((resolve) => setTimeout(resolve, Math.max(0, Math.ceil(deadline - performance.now()))));
  let missing = 0;
  for (const x of samples) {
    const v = x.view();
    const confirmed = v.turnId === x.turn && ['end_seen', 'aborted'].includes(v.state);
    if (!confirmed) missing++;
    assert.equal(confirmed, x.expected !== 'unknown');
    if (confirmed) assert.equal(v.state, x.expected);
  }
  assert.equal(missing, 4);
  console.log('ok  35s synthetic window: 0/5 normal unknown, 4/4 injected unknown, 0 mismatches, 0 pending. Explicit clears outside cohort.');
}

await pendingItems();
await delivery();
queueAndControl();
unknownAndReset();
concurrentCards();
await transports();
deferredAnswers();
await agentSteps();
await windowReport();
