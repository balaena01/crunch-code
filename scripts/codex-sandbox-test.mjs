// Codex is told about its read-only sandbox, so a test run asks for escalation on the first try (TODO tda0676;
// server/harness/codex.js sandboxWords).
//   node scripts/codex-sandbox-test.mjs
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

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(process.env.CRUNCH_SCRATCH || os.tmpdir(), 'crunch-codex-sb-'));
process.env.CRUNCH_DATA_DIR = path.join(tmp, 'data');
process.env.CRUNCH_CODEX_BIN = path.join(ROOT, 'scripts', 'fixtures', 'fake-codex.mjs');
process.env.CODEX_HOME = path.join(tmp, 'codex');
fs.mkdirSync(process.env.CRUNCH_DATA_DIR, { recursive: true });
const work = path.join(tmp, 'work');
fs.mkdirSync(work, { recursive: true });

const codex = await import('../server/harness/codex.js');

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

try {
  fs.rmSync(tmp, { recursive: true, force: true });
} catch {
  console.log(`(left: ${tmp})`);
}
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
