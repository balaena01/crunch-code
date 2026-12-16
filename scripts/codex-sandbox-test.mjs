// Codex is told about its read-only sandbox, so a test run asks for escalation on the first try (TODO tda0676;
// server/harness/codex.js sandboxWords).
//   node scripts/codex-sandbox-test.mjs
// Also checks one-time notices across turns with fake Codex, Claude Code and ACP agents.
// No model is called. The fake Codex (scripts/fixtures/fake-codex.mjs, "[sandbox-test]") acts as the model did in the
// Swarm runs of 2026-12-07: without the words its `npm test` fails in the sandbox first and it asks after that; with
// them it asks on the first try. The checks: the words reach a thread with tools (not a backstage thread without
// tools), the first try is the escalated one, the sandbox stays read-only (thread/start and turn/start), and the
// escalated command still runs only when our approval says allow (a deny is not run).
// A throwaway data folder (CRUNCH_DATA_DIR) and work folder in CRUNCH_SCRATCH or the OS temp folder, removed at the end.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(process.env.CRUNCH_SCRATCH || os.tmpdir(), 'crunch-codex-sb-'));
process.env.TEMP = process.env.TMP = process.env.TMPDIR = tmp;
process.env.CRUNCH_DATA_DIR = path.join(tmp, 'data');
process.env.CRUNCH_CODEX_BIN = path.join(ROOT, 'scripts', 'fixtures', 'fake-codex.mjs');
process.env.CRUNCH_CLAUDE_BIN = path.join(ROOT, 'scripts', 'fixtures', 'fake-claude.mjs');
process.env.CRUNCH_ANTIGRAVITY_BIN = path.join(ROOT, 'scripts', 'fixtures', 'fake-acp.mjs');
process.env.CRUNCH_ANTIGRAVITY_BRAIN = path.join(tmp, 'brain');
process.env.CODEX_HOME = path.join(tmp, 'codex');
fs.mkdirSync(process.env.CRUNCH_DATA_DIR, { recursive: true });
const work = path.join(tmp, 'work');
fs.mkdirSync(work, { recursive: true });

await import('./lib/test-env.mjs');
const codex = await import('../server/harness/codex.js');
const { SessionStore } = await import('../server/sessions.js');
const { readSession } = await import('../server/session-files.js');
const { GmHost } = await import('../server/gm/host.js');
const { checkDataDir, testPath } = await import('./lib/test-paths.mjs');
await checkDataDir();

let failed = 0;
let passed = 0;
function check(ok, label) {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}`);
}

// ── 1. the words ──
{
  const win = codex.sandboxWords('win32');
  const linux = codex.sandboxWords('linux');
  check(/read-only sandbox/.test(linux) && /on the first try/.test(linux) && /Do not try it in the sandbox first/.test(linux), 'sandboxWords: read-only sandbox, ask for escalation on the first try, not in the sandbox first');
  check(/node, npm, npx/.test(win) && !/node, npm, npx/.test(linux), 'sandboxWords: the Windows line (node / npm cannot start in the sandbox) only on Windows');
  check(/not a test result/.test(win), 'sandboxWords (Windows): an exit 1 with no output in the sandbox is not a test result');
}

// ── 2. turns with the fake Codex ──
async function turn({
  decision = 'allow',
  noTools = false,
  appendSystemPrompt = 'ADHD readers: short sentences.',
  content = '[sandbox-test] run the tests',
  resume,
  env,
} = {}) {
  const events = [];
  const asked = [];
  let threadId;
  let fresh;
  const approve = async (req) => {
    asked.push(req);
    return decision;
  };
  let error = null;
  try {
    await codex.runTurn({
      messages: [{ role: 'user', content }],
      emit: (e) => events.push(e),
      signal: null,
      approve,
      workspace: work,
      scratch: path.join(tmp, 'scratch'),
      model: 'default',
      appendSystemPrompt,
      resume,
      env,
      onSession: (id, info) => {
        threadId = id;
        fresh = info.fresh;
      },
      skills: false,
      noTools,
    });
  } catch (err) {
    error = String((err && err.message) || err);
  }
  const end = events.find((e) => e.type === 'turn.end');
  const answer = end?.messages[0]?.content || '';
  const fields = Object.fromEntries(answer.split(' | ').slice(1).map((kv) => kv.split('=')));
  const results = events.filter((e) => e.type === 'tool.result');
  return { events, asked, answer, fields, results, error, threadId, fresh };
}

{
  const r = await turn({ decision: 'allow' });
  check(!r.error && r.fields.words === 'yes', `a thread with tools gets the sandbox words in its developer instructions (${r.answer || r.error})`);
  check(r.fields.first === 'escalated', `the test run asks for escalation on the first try: no failed run in the sandbox first (first=${r.fields.first})`);
  check(r.results.length === 1 && r.results[0].ok, `one command result, and it passed (${r.results.map((x) => x.summary).join(', ')})`);
  check(r.asked.length === 1 && r.asked[0].tool === 'run_command', `the escalated command went through our approval once as run_command (${r.asked.map((a) => a.tool).join(',')})`);
  check(r.fields.sandbox === 'read-only' && r.fields.policy === 'readOnly', `the sandbox stays read-only (thread/start ${r.fields.sandbox}, turn/start ${r.fields.policy})`);
  check(r.fields.decision === 'accept' && r.fields.ran === 'yes', 'allowed: Codex gets accept and the command runs');
  check(r.fields.rules === 'yes', `the session's own rules stay in the developer instructions beside the words (rules=${r.fields.rules})`);
}

{
  const r = await turn({ decision: 'deny' });
  check(r.fields.first === 'escalated' && r.fields.decision === 'decline' && r.fields.ran === 'no', `denied (READ mode, a prohibition, the user): Codex gets decline and the command does not run (decision=${r.fields.decision}, ran=${r.fields.ran})`);
}

{
  for (const appendSystemPrompt of ['', 'Sample backstage instructions.']) {
    const r = await turn({ noTools: true, appendSystemPrompt, env: { FAKE_CODEX_EXPECT_INSTRUCTIONS: appendSystemPrompt } });
    check(r.fields.words === 'no', appendSystemPrompt ? 'noTools sends only the caller instructions in thread/start developerInstructions' : 'noTools omits empty developerInstructions from thread/start');
  }
}

// Each fake app-server checks the exact RPC argument. Check the thread ID too, since a failed
// resume can silently start another thread.
{
  const appendSystemPrompt = 'Sample role.\nDelegate sample tasks.';
  const env = { FAKE_CODEX_EXPECT_INSTRUCTIONS: `${appendSystemPrompt}\n\n${codex.sandboxWords()}` };
  const start = await turn({ appendSystemPrompt, env });
  const resume = start.threadId;
  check(!!resume && !start.error, 'thread/start sends the expected developerInstructions argument');
  for (const [content, trigger] of [['continue'], ['[compact] continue', 'auto'], ['/compact', 'manual'], ['continue again']]) {
    const r = await turn({ appendSystemPrompt, env, resume, content, decision: 'deny' });
    check(!!resume && r.threadId === resume && !r.fresh && !r.error, `thread/resume sends matching developerInstructions and keeps the thread ID: ${content}`);
    if (trigger !== 'manual') {
      check(r.answer.startsWith(`Codex done: ${content} | roots=`), `the user input stays unchanged: ${content}`);
    }
    if (trigger) {
      check(r.events.some((e) => e.crunch?.phase === 'done' && e.crunch.trigger === trigger), `fake Codex notifications produce a CRUNCH done event with trigger=${trigger}`);
    }
  }
  const lost = await turn({ appendSystemPrompt, env, resume: 'missing-thread', decision: 'deny' });
  check(lost.fresh && lost.threadId !== 'missing-thread' && lost.fields.words === 'yes' && lost.fields.decision === 'decline', 'a missing thread falls back to thread/start with matching developerInstructions and still asks for approval');
  const missing = await turn({ appendSystemPrompt, env, resume: 'missing-thread', content: '/compact' });
  check(!missing.threadId && missing.events.some((e) => e.key === 'srv.notice.codexCompactNoThread'), '/compact on a missing thread does not start a new one');
}

// SessionStore owns the notices. Each fake echoes the actual input so we can count deliveries.
{
  const { acpHarnessOf } = await import('../server/harness/acp-agents.js');
  const harnesses = { codex, 'claude-code': await import('../server/harness/claude.js'), antigravity: acpHarnessOf('antigravity') };
  const settings = {
    resolve: (ref) => ({ provider: 'harness', harness: ref.split('/')[0], ref, model: 'default', ready: true }),
    harness: { caps: (id) => harnesses[id].CAPS }, workspaces: [work],
  };
  let rejectCodexMethod;
  const store = new SessionStore({
    dir: testPath(path.join(process.env.CRUNCH_DATA_DIR, 'sessions')), settings,
    runner: (o) => harnesses[o.model.harness].runTurn({
      ...o, model: o.model.model, resume: o.harnessSession, onSession: o.onHarnessSession,
      skills: false, ask: null, approve: async () => 'deny',
      env: o.model.harness === 'codex' ? { FAKE_CODEX_REJECT_METHOD: rejectCodexMethod } : null,
    }),
  });
  const reports = [];
  // The real prompt path: a typed prompt carries the receipt the POST route issues (inputReceipt), and only then does
  // userTurn take the inbox's notices (freshInput, acceptInput).
  const P = GmHost.prototype;
  store.gm = {
    userTurn: P.userTurn, inputReceipt: P.inputReceipt, freshInput: P.freshInput, acceptInput: P.acceptInput, inputs: new Map(), session: null, queue: [],
    picked: () => [], pickText: () => '', markWorking() {}, deferredBrief: () => [], stillWaits: () => true,
    inbox: {
      state: { noticeEpoch: 0 }, setState() {}, drop() {}, acknowledge: () => true, putBack: (items) => reports.unshift(...items),
      get size() { return reports.length; }, take: () => reports.splice(0),
    },
    ensureFolder() {}, userActed() {}, turnSetup: () => ({}), carryFor: () => null, view: () => ({}), turnEnded() {}, onChild() {}, seePush() {},
  };
  const session = (kind, thread, id = 'codex') => {
    const s = store.create({ title: 'Sample', kind, modelRef: `${id}/default`, workspace: work, register: false, quiet: true });
    s.harnessSessions = { [id]: thread };
    s.harnessRules = { [id]: 'old' };
    s.raidNote = { text: 'SAMPLE_RAID_RESULT' };
    s.blockedNotes = ['SAMPLE_BLOCKED_OPERATION'];
    return s;
  };
  const pending = (s) => s.raidNote?.text === 'SAMPLE_RAID_RESULT' && s.blockedNotes?.[0] === 'SAMPLE_BLOCKED_OPERATION';
  const send = async (s, content, { reject = '', blocked = [] } = {}) => {
    rejectCodexMethod = reject;
    // (a whole request that arrived: only GameMaster's own session gets a receipt, as from server/routes/sessions.js)
    const receipt = store.gm.inputReceipt(s.id, { complete: true });
    const { turnId } = store.startTurn(s.id, { content, display: { text: content } }, { receipt });
    // Simulate the guard reporting more actions while a turn that carries no notice runs.
    if (blocked.length) store.runs.get(s.id).blocked.push(...blocked);
    for (let i = 0; store.runs.has(s.id) && i < 1000; i++) await sleep(20);
    if (store.runs.has(s.id)) throw new Error(`Fake ${s.modelRef} turn timed out`);
    const t = store.turnOf(s, s.turns.find((row) => row.id === turnId));
    const text = t.events.filter((e) => e.type === 'text.delta').map((e) => e.text).join('');
    const phases = t.events.filter((e) => e.crunch).map((e) => e.crunch.phase).join(',');
    const rejected = reject && t.outcome === 'error' && t.events.some((e) => e.type === 'error' && e.message.includes(`Rejected ${reject}`));
    const count = (word) => text.split(word).length - 1;
    return { outcome: t.outcome, phases, text, rejected, count, copies: [count('SAMPLE_RAID_RESULT'), count('SAMPLE_BLOCKED_OPERATION')].join(',') };
  };
  const s = session(null, 'missing-thread');
  const missing = await send(s, '/compact');
  check(missing.phases === 'none' && pending(s) && s.harnessRules.codex === 'old', 'a failed resume on /compact leaves the notices and rules pending');
  s.harnessSessions.codex = 'sample-thread';
  const failed = await send(s, '/compact', { reject: 'thread/compact/start', blocked: ['SAMPLE_EXTRA_BLOCK'] });
  check(failed.rejected && pending(s) && s.harnessRules.codex === 'old', 'a rejected compact request leaves the notices and rules pending');
  check(s.blockedNotes.join() === 'SAMPLE_BLOCKED_OPERATION,SAMPLE_EXTRA_BLOCK', 'a new block on a failed compact preserves the earlier one');
  const manual = await send(s, '/compact');
  check(manual.phases === 'start,done' && pending(s) && s.harnessRules.codex !== 'old', 'manual compaction refreshes rules but keeps both notices');
  store.flushAll();
  check(pending(readSession(store.dir, s.id)), 'the saved session retains both pending notices across compaction');
  const refused = await send(s, 'try', { reject: 'turn/start' });
  check(refused.rejected && pending(s), 'a rejected turn/start keeps the notices');
  const next = await send(s, '[compact] next');
  check(next.phases === 'start,done' && next.text.includes('resumed=yes') && next.copies === '1,1' && next.count('SAMPLE_EXTRA_BLOCK') === 1 &&
    !next.text.includes('# Rules and prohibitions') && !s.raidNote && !s.blockedNotes.length,
    'the resumed prompt gets all notices once, even with automatic compaction, without repeating refreshed rules');
  const later = await send(s, 'again');
  check(later.outcome === 'ok' && later.copies === '0,0' && !later.count('SAMPLE_EXTRA_BLOCK'), 'the following prompt does not repeat any notice');

  const gm = session('gm', 'sample-gm-thread');
  store.gm.session = gm;
  const direct = await send(gm, '/compact');
  check(direct.phases === 'start,done' && pending(gm), 'GameMaster keeps both notices on a bare /compact');
  reports.push({ kind: 'end', id: 'sample', title: 'SAMPLE_REPORT', seq: 7, outcome: 'ok' });
  const prefixed = await send(gm, '/compact');
  check(!prefixed.phases && prefixed.text.includes('SAMPLE_REPORT') && prefixed.copies === '1,1' && !gm.raidNote && !gm.blockedNotes.length,
    'a report before /compact makes a regular GM prompt that receives both notices');

  for (const [id, failure, method] of [['claude-code', '[reject-resume]', '--resume'], ['antigravity', '[reject-prompt]', 'session/prompt']]) {
    const other = session(null, 'sample-session', id);
    const compact = await send(other, '/compact');
    check(compact.phases === 'start,done' && pending(other), `${id} leaves both notices pending during manual compaction`);
    const refused = await send(other, failure, { reject: method });
    check(refused.rejected && pending(other), `${id} keeps both notices when ${method} fails before acceptance`);
    const accepted = await send(other, '[echo-prompt]');
    check(accepted.outcome === 'ok' && accepted.copies === '1,1' && !other.raidNote && !other.blockedNotes.length,
      `${id} accepts both notices once with the next regular prompt`);
    const again = await send(other, '[echo-prompt]');
    check(again.outcome === 'ok' && again.copies === '0,0', `${id} does not repeat either notice`);
  }

  const held = session(null, 'sample-thread');
  held.blockedNotes = ['REPEATED', 'OLDEST', 'KEPT_A', 'KEPT_B', 'KEPT_C'];
  const combined = await send(held, '/compact', { blocked: ['REPEATED', 'NEW_BLOCK'] });
  const expected = ['KEPT_A', 'KEPT_B', 'KEPT_C', 'REPEATED', 'NEW_BLOCK'];
  check(combined.phases === 'start,done' && held.blockedNotes.join() === expected.join(),
    'new blocks during compaction keep the five most recent distinct pending notices');
  const delivered = await send(held, 'next');
  check(delivered.outcome === 'ok' && expected.every((line) => delivered.count(line) === 1) && !delivered.count('OLDEST') && !held.blockedNotes.length,
    'the next prompt receives each retained block once and clears the pending list');
  store.flushAll();
}

try {
  fs.rmSync(tmp, { recursive: true, force: true });
} catch {
  console.log(`(left: ${tmp})`);
}
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
