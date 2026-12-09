// Unit tests for GM watch toggle (PATCH /api/sessions/:id { gmWatched } and session_watch tool):
//   node scripts/gm-watch-test.mjs
// Verifies without calling any real model or API:
//   1. Toggling gmWatched ON/OFF on user-created sessions updates watching(), meta, and broadcasts SSE.
//   2. Toggling gmWatched OFF/ON on GM-created (byYou: true) sessions clears/restores gmWatched,
//      updates sessions_list watched flag while preserving byYou, stops/resumes onChild notices,
//      and persists across GmHost reload.
//   3. session_watch tool (on: false / true) behaves identically on byYou: true sessions and broadcasts SSE.
//   4. Refuses gmWatched on GM's own session (400 err.gm.watch), non-boolean values (400 err.gm.watchValue),
//      and gmWatched: true on archived sessions (409 err.gm.watchArchived).
import { TEST_DATA_DIR } from './lib/test-env.mjs';
import { checkDataDir, testPath } from './lib/test-paths.mjs';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';

const { Settings } = await import('../server/settings.js');
const { SessionStore } = await import('../server/sessions.js');
const { GmHost } = await import('../server/gm/host.js');
const { handlers } = await import('../server/gm/tools.js');

checkDataDir();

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
            /* ignore */
          }
        }
      }
    }
    return out;
  };
  return res;
}

const workDir = testPath(path.join(TEST_DATA_DIR, 'work'));
const sessionsDir = testPath(path.join(TEST_DATA_DIR, 'sessions'));
fs.mkdirSync(workDir, { recursive: true });
fs.mkdirSync(sessionsDir, { recursive: true });

const settings = new Settings();
settings.addWorkspace(workDir, { last: true });
const store = new SessionStore({
  dir: sessionsDir,
  settings,
  runner: async ({ emit }) => {
    emit({ type: 'text.delta', text: 'ok' });
  },
});
const gm = new GmHost({ store, settings, mcpUrl: 'http://127.0.0.1:0/api/gm/mcp' });
store.gm = gm;

let gm2 = null;
const sse = mockSseRes();

try {
  // Start GameMaster session (wake off so onChild queues in inbox without starting turns)
  const gmMeta = gm.start({ modelRef: 'mock/mock-agent' });
  gm.setState({ wake: { on: false } });
  const gmSession = store.get(gmMeta.id);

  // User-created session U and GM-created session C (byYou: true)
  const U = store.create({ title: 'user-session', workspace: workDir, modelRef: 'mock/mock-agent' });
  const C = store.create({ title: 'gm-child', workspace: workDir, modelRef: 'mock/mock-agent', quiet: true });
  gm.adopt(C);

  const H = handlers({
    store,
    settings,
    gm: gmSession,
    host: gm,
    permit: async () => 'allow',
    uiLang: 'ja',
  });
  const listRow = async (seq) => {
    const r = await H.sessions_list();
    const m = /<session-output[^>]*>\n([\s\S]*)\n<\/session-output>/.exec(r.output);
    const list = JSON.parse(m ? m[1] : r.output);
    return list.find((x) => x.n === seq);
  };

  store.feed(sse);
  const lastSessionEv = (id) => {
    const evs = sse.events().filter((e) => e.type === 'session' && e.session && e.session.id === id);
    return evs.length ? evs[evs.length - 1].session : null;
  };

  // 1. User session: PATCH gmWatched ON / OFF
  check(!gm.watching(U.id) && !store.meta(U).gmWatched, 'user session starts unwatched');
  const uOn = store.patch(U.id, { gmWatched: true });
  check(uOn.gmWatched === true && gm.watching(U.id) === true, 'PATCH gmWatched: true watches user session');
  check(lastSessionEv(U.id)?.gmWatched === true, 'SSE broadcast includes gmWatched: true after PATCH ON');

  const uOff = store.patch(U.id, { gmWatched: false });
  check(!uOff.gmWatched && gm.watching(U.id) === false, 'PATCH gmWatched: false unwatches user session');
  check(!lastSessionEv(U.id)?.gmWatched, 'SSE broadcast clears gmWatched after PATCH OFF');

  // 2. GM-created session (byYou: true): PATCH gmWatched OFF / ON
  check(gm.watching(C.id) === true && !!store.meta(C).gmBy && store.meta(C).gmWatched === true, 'GM-created session starts watched with gmBy');
  const cOff = store.patch(C.id, { gmWatched: false });
  check(!!cOff.gmBy && !cOff.gmWatched && gm.watching(C.id) === false, 'PATCH gmWatched: false unwatches GM-created session while keeping gmBy');
  check(!lastSessionEv(C.id)?.gmWatched, 'SSE broadcast clears gmWatched on GM-created session');
  const rowOff = await listRow(C.seq);
  check(rowOff && rowOff.byYou === true && rowOff.watched === false, 'sessions_list shows byYou: true, watched: false after PATCH OFF');

  // Notifications stop while unwatched
  gm.onChild(C, 'end', { outcome: 'ok', turn: 'turn-unwatched-1' });
  check(gm.inbox.size === 0, 'onChild adds no notice for unwatched GM-created session');

  // Persists across reload of gm.json
  gm2 = new GmHost({ store, settings, mcpUrl: 'http://127.0.0.1:0/api/gm/mcp' });
  check(gm2.watching(C.id) === false && gm2.watching(U.id) === false, 'unwatch persists across GmHost reload');

  // Re-enable watch via PATCH
  const cOn = store.patch(C.id, { gmWatched: true });
  check(cOn.gmWatched === true && gm.watching(C.id) === true, 'PATCH gmWatched: true re-watches GM-created session');
  check(lastSessionEv(C.id)?.gmWatched === true, 'SSE broadcast restores gmWatched: true');
  const rowOn = await listRow(C.seq);
  check(rowOn && rowOn.byYou === true && rowOn.watched === true, 'sessions_list shows byYou: true, watched: true after PATCH ON');

  gm.onChild(C, 'end', { outcome: 'ok', turn: 'turn-rewatched-1' });
  check(gm.inbox.size === 1, 'onChild resumes notices after re-watching GM-created session');

  // 3. session_watch tool consistency on byYou: true session
  const evCountBefore = sse.events().length;
  const toolOff = await H.session_watch({ id: `#${C.seq}`, on: false });
  const toolOffOut = JSON.parse(toolOff.output);
  check(toolOff.ok && toolOffOut.watched === false && gm.watching(C.id) === false, 'session_watch(on: false) unwatches GM-created session');
  const rowToolOff = await listRow(C.seq);
  check(rowToolOff && rowToolOff.byYou === true && rowToolOff.watched === false, 'sessions_list reflects watched: false right after session_watch(on: false)');
  check(sse.events().length > evCountBefore && !lastSessionEv(C.id)?.gmWatched, 'session_watch(on: false) broadcasts SSE update');

  const inboxBefore = gm.inbox.size;
  gm.onChild(C, 'end', { outcome: 'ok', turn: 'turn-after-tool-off' });
  check(gm.inbox.size === inboxBefore, 'onChild adds no notice after session_watch(on: false)');

  const toolOn = await H.session_watch({ id: `#${C.seq}`, on: true });
  const toolOnOut = JSON.parse(toolOn.output);
  check(toolOn.ok && toolOnOut.watched === true && gm.watching(C.id) === true, 'session_watch(on: true) re-watches GM-created session');
  check(lastSessionEv(C.id)?.gmWatched === true, 'session_watch(on: true) broadcasts SSE update');

  // 4. Refusals: GM session, non-boolean, archived session
  const expectErr = (fn, status, key, label) => {
    try {
      fn();
      check(false, `${label} (did not throw)`);
    } catch (err) {
      check(err.status === status && err.key === key, `${label} (${err.status} ${err.key})`);
    }
  };
  expectErr(() => store.patch(gmSession.id, { gmWatched: true }), 400, 'err.gm.watch', 'PATCH gmWatched: true on GM session is refused');
  expectErr(() => store.patch(gmSession.id, { gmWatched: false }), 400, 'err.gm.watch', 'PATCH gmWatched: false on GM session is refused');
  expectErr(() => store.patch(U.id, { gmWatched: 'yes' }), 400, 'err.gm.watchValue', 'PATCH non-boolean gmWatched is refused');

  store.patch(U.id, { gmWatched: true });
  store.patch(U.id, { archived: true });
  expectErr(() => store.patch(U.id, { gmWatched: true }), 409, 'err.gm.watchArchived', 'PATCH gmWatched: true on archived session is refused');
  const uArchOff = store.patch(U.id, { gmWatched: false });
  check(!uArchOff.gmWatched && !gm.watching(U.id), 'PATCH gmWatched: false on archived session is allowed');
} finally {
  sse.end();
  clearInterval(gm.timerTick);
  clearTimeout(gm.timer);
  if (gm2) {
    clearInterval(gm2.timerTick);
    clearTimeout(gm2.timer);
  }
  for (const t of store.timers.values()) clearTimeout(t);
  fs.rmSync(testPath(TEST_DATA_DIR), { recursive: true, force: true });
}

console.log(`\ngm-watch-test: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
