// Mock-only unit & integration tests for Pipeline Workflows (Phase 1A):
//   1. Schema validation (legacy RAID compat + 6 pipeline step kinds + requires auto-calc + invalid rejection + shell quoting)
//   2. cmd step (crunch-sh runGuarded vs fallback + digest:true)
//   3. sh_batch & sh_probe steps (crunch-sh available vs crunch_sh_required structured error)
//   4. gate step (ask/edit pause + approve/cancel + FULL ACCESS bypass vs always:true & choice pause)
//   5. wait step (mock CI pending->success, CI failure details, timer wait)
//   6. agent step (mock runner + template expansion of objective/input/steps/branch/folder)
//   7. Persistence, boot restore() (running->interrupted, waiting_gate/waiting restored), resume() preserving outputs, cancel(), HTTP routes
//   8. Starter workflow .crunch-code/workflows/dev-ship.json loads & validates via OrchStore.workflows()
import { TEST_DATA_DIR } from './lib/test-env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkDataDir, testPath } from './lib/test-paths.mjs';

await checkDataDir();

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { OrchStore } = await import('../server/orchestrator/store.js');
const { WorkflowRunner, renderTemplate, cleanPipelineWorkflow } = await import('../server/workflow/index.js');
const { workflowRoute } = await import('../server/routes/workflow.js');
const { orchRoute } = await import('../server/routes/orch.js');

let passed = 0;
let failed = 0;
function check(ok, msg) {
  if (ok) {
    passed++;
    console.log(`  PASS  ${msg}`);
  } else {
    failed++;
    console.error(`  FAIL  ${msg}`);
  }
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-wf-pipeline-'));
const runsDir = path.join(tmpDir, 'workflow-runs');
const repoDir = path.join(tmpDir, 'repo');
fs.mkdirSync(repoDir, { recursive: true });

function waitForFinalStatus(runner, runId, timeoutMs = 5000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      const r = runner.get(runId);
      if (r && ['completed', 'failed', 'cancelled', 'interrupted'].includes(r.status)) return resolve(r);
      if (Date.now() - start > timeoutMs) return reject(new Error(`Timeout waiting for final status of ${runId} (got ${r && r.status})`));
      setTimeout(tick, 15);
    };
    tick();
  });
}

function makeMockSessionStore({ permission = 'ask' } = {}) {
  const events = [];
  const s = { id: 'a1b2c3d4', seq: 1, title: 'Test Session', workspace: repoDir, permission, uiLang: 'en', turns: [] };
  return {
    events,
    session: s,
    runs: new Map(),
    sessions: new Map([[s.id, s]]),
    get: (id) => {
      if (id !== s.id) throw Object.assign(new Error('not found'), { status: 404 });
      return s;
    },
    tell: (ev) => events.push(ev),
  };
}

try {
  // ── 1. Schema validation & legacy RAID compatibility ───────────────────
  console.log('\n[1] Schema validation & legacy RAID compatibility');
  const orchStore = new OrchStore();

  const legacyRaid = orchStore.cleanWorkflow(
    {
      title: 'Legacy RAID',
      phases: [{ id: 'p1', title: 'PLAN', tasks: [{ key: 't1', type: 'research', spec: 'Check {{objective}}' }] }],
    },
    'legacy-raid',
  );
  check(legacyRaid.id === 'legacy-raid' && Array.isArray(legacyRaid.phases) && !legacyRaid.steps, 'legacy RAID workflow still validates cleanly without kind');

  const fullPipeline = orchStore.cleanWorkflow(
    {
      kind: 'pipeline',
      title: 'All 6 step kinds',
      description: 'Exercises every Phase 1 step type.',
      inputs: [{ key: 'env', label: 'Environment', default: 'staging', required: true }],
      steps: [
        { id: 's_cmd', title: 'Run echo', kind: 'cmd', cmd: 'echo {{input.env}}', digest: true, timeoutSec: 30 },
        {
          id: 's_batch',
          title: 'Parallel checks',
          kind: 'sh_batch',
          jobs: [
            { id: 'a', cmd: 'echo a' },
            { id: 'b', cmd: 'echo b', after: ['a'] },
          ],
        },
        { id: 's_probe', title: 'Wait server', kind: 'sh_probe', target: 'http://127.0.0.1:4321/health', wait: 5, method: 'HEAD' },
        { id: 's_agent', title: 'Summarize', kind: 'agent', prompt: 'Review {{steps.s_batch.out}} for {{objective}}', permission: 'read' },
        { id: 's_gate', title: 'Pick mode', kind: 'gate', mode: 'choice', options: ['deploy', 'skip'], always: true },
        { id: 's_wait_t', title: 'Cooldown', kind: 'wait', waitKind: 'timer', seconds: 2 },
        { id: 's_wait_ci', title: 'CI', kind: 'wait', waitKind: 'ci', workflow: 'CI', timeoutMin: 10 },
      ],
    },
    'all-six',
  );
  check(
    fullPipeline.kind === 'pipeline' &&
      fullPipeline.steps.length === 7 &&
      fullPipeline.requires.includes('crunch-sh') &&
      fullPipeline.inputs.length === 1,
    'pipeline workflow with all 6 step kinds validates and auto-computes requires: ["crunch-sh"]',
  );

  const noShPipeline = cleanPipelineWorkflow(
    { kind: 'pipeline', title: 'Plain', steps: [{ id: 'a', title: 'Echo', kind: 'cmd', cmd: 'echo hi' }] },
    'plain',
  );
  check(Array.isArray(noShPipeline.requires) && noShPipeline.requires.length === 0, 'pipeline without sh_batch/sh_probe has empty requires');

  const expectInvalid = (fn, label) => {
    let threw = false;
    try {
      fn();
    } catch {
      threw = true;
    }
    check(threw, `rejects invalid workflow: ${label}`);
  };
  expectInvalid(() => cleanPipelineWorkflow({ kind: 'pipeline', steps: [] }, 'empty'), 'empty steps');
  expectInvalid(() => cleanPipelineWorkflow({ kind: 'pipeline', steps: [{ id: 'a', kind: 'cmd', cmd: 'echo 1' }, { id: 'a', kind: 'cmd', cmd: 'echo 2' }] }, 'dup'), 'duplicate step id');
  expectInvalid(() => cleanPipelineWorkflow({ kind: 'pipeline', steps: [{ id: 'a', kind: 'bogus' }] }, 'badkind'), 'unknown step kind');
  expectInvalid(() => cleanPipelineWorkflow({ kind: 'pipeline', steps: [{ id: 'a', kind: 'sh_batch', jobs: [{ id: 'j1', cmd: 'echo 1', after: ['missing'] }] }] }, 'baddep'), 'unknown sh_batch job dependency');
  expectInvalid(() => cleanPipelineWorkflow({ kind: 'pipeline', steps: [{ id: 'a', kind: 'gate', mode: 'choice', options: ['only-one'] }] }, 'badgate'), 'choice gate with <2 options');
  expectInvalid(() => cleanPipelineWorkflow({ kind: 'pipeline', steps: [{ id: 'a', kind: 'wait', waitKind: 'timer' }] }, 'badtimer'), 'timer wait without seconds');

  const renderedSafe = renderTemplate('git push origin {{branch}} && echo {{input.msg}}', { branch: 'dev', inputs: { msg: 'hello; rm -rf /' } }, { shellQuote: true });
  check(renderedSafe === "git push origin dev && echo 'hello; rm -rf /'", `shellQuote safely quotes shell metacharacters (${renderedSafe})`);

  // ── 2. cmd step: crunch-sh runGuarded vs fallback + digest:true ────────
  console.log('\n[2] cmd step (crunch-sh runGuarded vs fallback + digest)');
  orchStore.setWorkflow(
    'cmd-digest-test',
    {
      kind: 'pipeline',
      title: 'Cmd & Digest',
      steps: [{ id: 'big', title: 'Produce big output', kind: 'cmd', cmd: 'echo {{objective}}', digest: true }],
    },
    { workspace: repoDir },
  );

  let shRunCalled = 0;
  let digestCalled = 0;
  const ss2 = makeMockSessionStore({ permission: 'full' });
  const runnerSh = new WorkflowRunner({
    runsDir,
    orchStore,
    sessionStore: ss2,
    shHost: {
      isAvailable: () => true,
      client: {
        run: async ({ cmd }) => {
          if (cmd.startsWith('smart_digest')) {
            digestCalled++;
            return { text: 'DIGESTED_SUMMARY', exit_code: 0 };
          }
          return { text: '', exit_code: 0 };
        },
      },
      onPush: () => {},
    },
    runGuardedFn: async (_ctx, args) => {
      shRunCalled++;
      return { ok: true, output: 'x'.repeat(3500), summary: `ran ${args.cmd}`, spill_path: '/tmp/big.log' };
    },
    getGitInfo: async () => ({ branch: 'dev', head: 'abc1234', root: repoDir, githubSlug: 'o/r' }),
  });

  const runCmdSh = await runnerSh.start({ sessionId: ss2.session.id, workflowId: 'cmd-digest-test', objective: 'build' });
  const doneCmdSh = await runnerSh.waitUntilSettled(runCmdSh.id);
  check(
    doneCmdSh.status === 'completed' && shRunCalled === 1 && digestCalled === 1 && doneCmdSh.outputs.big.out === 'DIGESTED_SUMMARY',
    'cmd step uses crunch-sh runGuarded when available and runs smart_digest when digest:true',
  );

  let fallbackCalled = 0;
  const runnerNoSh = new WorkflowRunner({
    runsDir,
    orchStore,
    sessionStore: ss2,
    shHost: { isAvailable: () => false },
    runCommand: async ({ cmd }) => {
      fallbackCalled++;
      return { ok: true, output: Array.from({ length: 120 }, (_, i) => `line-${i + 1}: ${cmd} — payload-text`).join('\n'), summary: 'exit 0' };
    },
    getGitInfo: async () => ({ branch: 'dev', head: 'abc1234', root: repoDir, githubSlug: 'o/r' }),
  });
  const runCmdFb = await runnerNoSh.start({ sessionId: ss2.session.id, workflowId: 'cmd-digest-test', objective: 'fallback-arg' });
  const doneCmdFb = await runnerNoSh.waitUntilSettled(runCmdFb.id);
  check(
    doneCmdFb.status === 'completed' && fallbackCalled === 1 && doneCmdFb.outputs.big.out.includes('lines omitted'),
    'cmd step falls back cleanly when crunch-sh is unavailable and clips digest output',
  );

  // ── 3. sh_batch & sh_probe: available vs crunch_sh_required ────────────
  console.log('\n[3] sh_batch & sh_probe (available vs crunch_sh_required)');
  orchStore.setWorkflow(
    'sh-only-test',
    {
      kind: 'pipeline',
      title: 'Sh Batch & Probe',
      steps: [
        {
          id: 'bat',
          title: 'Batch',
          kind: 'sh_batch',
          jobs: [
            { id: 'j1', cmd: 'echo one' },
            { id: 'j2', cmd: 'echo two', after: ['j1'] },
          ],
        },
        { id: 'prb', title: 'Probe', kind: 'sh_probe', target: 'http://127.0.0.1:3999/health', wait: 3, method: 'HEAD' },
      ],
    },
    { workspace: repoDir },
  );

  let batchArgsSeen = null;
  let probeCmdSeen = '';
  const runnerShOps = new WorkflowRunner({
    runsDir,
    orchStore,
    sessionStore: ss2,
    shHost: { isAvailable: () => true, client: {} },
    runBatchGuardedFn: async (_ctx, args) => {
      batchArgsSeen = args;
      return {
        ok: true,
        output: 'one\ntwo',
        summary: '2/2 ok',
        results: [
          { exit_code: 0, elapsed_ms: 5 },
          { exit_code: 0, elapsed_ms: 7 },
        ],
      };
    },
    runGuardedFn: async (_ctx, args) => {
      probeCmdSeen = args.cmd;
      return { ok: true, output: '200 OK', summary: 'exit 0' };
    },
    getGitInfo: async () => ({ branch: 'dev', head: 'abc1234', root: repoDir, githubSlug: 'o/r' }),
  });

  const runShOk = await runnerShOps.start({ sessionId: ss2.session.id, workflowId: 'sh-only-test' });
  const doneShOk = await runnerShOps.waitUntilSettled(runShOk.id);
  check(
    doneShOk.status === 'completed' &&
      batchArgsSeen &&
      batchArgsSeen.jobs.length === 2 &&
      probeCmdSeen.startsWith('probe --wait 3 -X HEAD http://127.0.0.1:3999/health'),
    `sh_batch and sh_probe execute cleanly via crunch-sh (${probeCmdSeen})`,
  );

  const runnerMissingSh = new WorkflowRunner({
    runsDir,
    orchStore,
    sessionStore: ss2,
    shHost: { isAvailable: () => false },
    getGitInfo: async () => ({ branch: 'dev', head: 'abc1234', root: repoDir, githubSlug: 'o/r' }),
  });
  const runBatchNoSh = await runnerMissingSh.start({ sessionId: ss2.session.id, workflowId: 'sh-only-test' });
  const failBatchNoSh = await runnerMissingSh.waitUntilSettled(runBatchNoSh.id);
  check(
    failBatchNoSh.status === 'failed' &&
      failBatchNoSh.errorCode === 'crunch_sh_required' &&
      failBatchNoSh.requiredExtension === 'crunch-sh' &&
      failBatchNoSh.steps[0].errorCode === 'crunch_sh_required',
    'sh_batch without crunch-sh stops with structured crunch_sh_required error',
  );

  orchStore.setWorkflow(
    'probe-only-test',
    { kind: 'pipeline', title: 'Probe only', steps: [{ id: 'p', title: 'Probe', kind: 'sh_probe', target: '3999', tcp: true }] },
    { workspace: repoDir },
  );
  const runProbeNoSh = await runnerMissingSh.start({ sessionId: ss2.session.id, workflowId: 'probe-only-test' });
  const failProbeNoSh = await runnerMissingSh.waitUntilSettled(runProbeNoSh.id);
  check(
    failProbeNoSh.status === 'failed' && failProbeNoSh.errorCode === 'crunch_sh_required' && failProbeNoSh.requiredExtension === 'crunch-sh',
    'sh_probe without crunch-sh stops with structured crunch_sh_required error',
  );

  // ── 4. gate step: ask/edit pause + FULL ACCESS bypass vs always & choice ──
  console.log('\n[4] gate step (ask/edit pause, FULL ACCESS bypass, always:true, choice)');
  orchStore.setWorkflow(
    'gate-flow-test',
    {
      kind: 'pipeline',
      title: 'Gate Flow',
      steps: [
        { id: 'g_confirm', title: 'Soft confirm', kind: 'gate', mode: 'confirm', prompt: 'Proceed?' },
        { id: 'g_always', title: 'Hard confirm', kind: 'gate', mode: 'confirm', always: true, prompt: 'Really ship?' },
        { id: 'g_choice', title: 'Choose target', kind: 'gate', mode: 'choice', options: ['dev', 'main'], prompt: 'Pick branch' },
        { id: 'after', title: 'Use gate outputs', kind: 'agent', prompt: 'confirm={{steps.g_confirm.out}}|always={{steps.g_always.out}}|choice={{steps.g_choice.out}}' },
      ],
    },
    { workspace: repoDir },
  );

  let seenPromptAsk = '';
  const ssAsk = makeMockSessionStore({ permission: 'ask' });
  const runnerAsk = new WorkflowRunner({
    runsDir,
    orchStore,
    sessionStore: ssAsk,
    runAgent: async ({ prompt }) => {
      seenPromptAsk = prompt;
      return { ok: true, out: 'agent-done' };
    },
    getGitInfo: async () => ({ branch: 'dev', head: 'abc1234', root: repoDir, githubSlug: 'o/r' }),
  });

  const rAsk = await runnerAsk.start({ sessionId: ssAsk.session.id, workflowId: 'gate-flow-test' });
  const wAsk1 = await runnerAsk.waitUntilSettled(rAsk.id);
  check(wAsk1.status === 'waiting_gate' && wAsk1.currentStepId === 'g_confirm', 'ask mode pauses at soft confirm gate');
  runnerAsk.answerGate(rAsk.id, { decision: 'approve', note: 'looks good' });
  const wAsk2 = await runnerAsk.waitUntilSettled(rAsk.id);
  check(wAsk2.status === 'waiting_gate' && wAsk2.currentStepId === 'g_always', 'advances to always:true confirm gate');
  runnerAsk.answerGate(rAsk.id, { decision: 'approve', note: 'ship it' });
  const wAsk3 = await runnerAsk.waitUntilSettled(rAsk.id);
  check(wAsk3.status === 'waiting_gate' && wAsk3.currentStepId === 'g_choice', 'advances to choice gate');

  let badChoiceThrew = false;
  try {
    runnerAsk.answerGate(rAsk.id, { decision: 'approve', choice: 'invalid-branch' });
  } catch (err) {
    badChoiceThrew = err && err.status === 400;
  }
  check(badChoiceThrew, 'choice gate rejects choice not in options with 400');

  runnerAsk.answerGate(rAsk.id, { decision: 'approve', choice: 'dev', note: 'go' });
  const doneAsk = await runnerAsk.waitUntilSettled(rAsk.id);
  check(
    doneAsk.status === 'completed' && seenPromptAsk === 'confirm=looks good|always=ship it|choice=dev\ngo',
    `gate approve passes choice and note into {{steps.<id>.out}} (${seenPromptAsk})`,
  );

  // FULL ACCESS mode: g_confirm auto-skips with note='FULL ACCESS', g_always & g_choice STILL pause!
  const ssFull = makeMockSessionStore({ permission: 'full' });
  const runnerFull = new WorkflowRunner({
    runsDir,
    orchStore,
    sessionStore: ssFull,
    runAgent: async ({ prompt }) => ({ ok: true, out: prompt }),
    getGitInfo: async () => ({ branch: 'dev', head: 'abc1234', root: repoDir, githubSlug: 'o/r' }),
  });
  const rFull = await runnerFull.start({ sessionId: ssFull.session.id, workflowId: 'gate-flow-test' });
  const wFull1 = await runnerFull.waitUntilSettled(rFull.id);
  check(
    wFull1.status === 'waiting_gate' &&
      wFull1.steps[0].status === 'skipped' &&
      wFull1.steps[0].note === 'FULL ACCESS' &&
      wFull1.currentStepId === 'g_always',
    'FULL ACCESS auto-passes confirm gate without always:true (skipped, note="FULL ACCESS") and stops at always:true gate',
  );
  runnerFull.answerGate(rFull.id, { decision: 'approve' });
  const wFull2 = await runnerFull.waitUntilSettled(rFull.id);
  check(wFull2.status === 'waiting_gate' && wFull2.currentStepId === 'g_choice', 'FULL ACCESS still pauses at mode:"choice" gate');
  const cancelledGate = runnerFull.answerGate(rFull.id, { decision: 'cancel' });
  check(cancelledGate.status === 'cancelled' && cancelledGate.steps[2].status === 'cancelled', 'gate cancel marks step and run cancelled');

  // ── 5. wait step: mock CI success / failure + timer ────────────────────
  console.log('\n[5] wait step (mock CI success / failure + timer)');
  orchStore.setWorkflow(
    'wait-ci-test',
    { kind: 'pipeline', title: 'CI Wait', steps: [{ id: 'ci', title: 'Wait CI', kind: 'wait', waitKind: 'ci', workflow: 'Tests', timeoutMin: 5 }] },
    { workspace: repoDir },
  );

  let polls = 0;
  const runnerCiOk = new WorkflowRunner({
    runsDir,
    orchStore,
    sessionStore: ssFull,
    ciPollMs: 25,
    pollCi: async () => {
      polls++;
      if (polls === 1) return { state: 'pending', runs: [{ id: 10, name: 'Tests', status: 'in_progress', conclusion: '', url: 'https://github.com/o/r/actions/runs/10' }] };
      return { state: 'success', runs: [{ id: 10, name: 'Tests', status: 'completed', conclusion: 'success', url: 'https://github.com/o/r/actions/runs/10' }] };
    },
    getGitInfo: async () => ({ branch: 'dev', head: 'deadbeef', root: repoDir, githubSlug: 'o/r' }),
  });
  const rCiOk = await runnerCiOk.start({ sessionId: ssFull.session.id, workflowId: 'wait-ci-test' });
  const doneCiOk = await waitForFinalStatus(runnerCiOk, rCiOk.id);
  check(doneCiOk.status === 'completed' && polls >= 2 && doneCiOk.outputs.ci.out.includes('Tests: success'), 'wait(ci) polls pending -> success and records run info');

  const runnerCiFail = new WorkflowRunner({
    runsDir,
    orchStore,
    sessionStore: ssFull,
    ciPollMs: 20,
    pollCi: async () => ({
      state: 'failure',
      error: 'Tests (failure https://github.com/o/r/actions/runs/99)',
      runs: [{ id: 99, name: 'Tests', status: 'completed', conclusion: 'failure', url: 'https://github.com/o/r/actions/runs/99' }],
    }),
    getGitInfo: async () => ({ branch: 'dev', head: 'deadbeef', root: repoDir, githubSlug: 'o/r' }),
  });
  const rCiFail = await runnerCiFail.start({ sessionId: ssFull.session.id, workflowId: 'wait-ci-test' });
  const doneCiFail = await waitForFinalStatus(runnerCiFail, rCiFail.id);
  check(doneCiFail.status === 'failed' && doneCiFail.error.includes('Tests') && doneCiFail.error.includes('/runs/99'), 'wait(ci) failure records failed workflow name and URL');

  // Timer wait (short mocked clock or 1s timer; use 1s wait with accelerated resumeAt via restore)
  orchStore.setWorkflow(
    'wait-timer-test',
    { kind: 'pipeline', title: 'Timer Wait', steps: [{ id: 't', title: 'Pause', kind: 'wait', waitKind: 'timer', seconds: 1 }] },
    { workspace: repoDir },
  );
  let clock = 1000000;
  const runnerTimer = new WorkflowRunner({
    runsDir,
    orchStore,
    sessionStore: ssFull,
    now: () => clock,
    getGitInfo: async () => ({ branch: 'dev', head: 'abc1234', root: repoDir, githubSlug: 'o/r' }),
  });
  const rTimer = await runnerTimer.start({ sessionId: ssFull.session.id, workflowId: 'wait-timer-test' });
  const wTimer = await runnerTimer.waitUntilSettled(rTimer.id);
  check(wTimer.status === 'waiting' && wTimer.steps[0].wait && wTimer.steps[0].wait.resumeAt === 1001000, 'wait(timer) persists resumeAt and enters waiting state');
  runnerTimer.stopAll();
  // Simulate server restart after resumeAt passed
  clock = 1002000;
  const runnerTimer2 = new WorkflowRunner({
    runsDir,
    orchStore,
    sessionStore: ssFull,
    now: () => clock,
    getGitInfo: async () => ({ branch: 'dev', head: 'abc1234', root: repoDir, githubSlug: 'o/r' }),
  });
  const restored = runnerTimer2.restore();
  const doneTimer = await waitForFinalStatus(runnerTimer2, rTimer.id);
  check(restored.waiting >= 1 && doneTimer.status === 'completed', 'restore() re-arms waiting timer run and completes it');

  // ── 6. agent step + template expansion + persistence + resume + cancel + HTTP routes ──
  console.log('\n[6] agent step, resume preserving outputs, cancel, and HTTP routes');
  orchStore.setWorkflow(
    'resume-flow-test',
    {
      kind: 'pipeline',
      title: 'Resume Test',
      inputs: [{ key: 'tag', default: 'v1' }],
      steps: [
        { id: 's1', title: 'Step 1', kind: 'cmd', cmd: 'echo first' },
        { id: 's2', title: 'Step 2', kind: 'agent', prompt: 'obj={{objective}} tag={{input.tag}} prev={{steps.s1.out}} br={{branch}} dir={{folder}}' },
        { id: 's3', title: 'Step 3', kind: 'cmd', cmd: 'echo final' },
      ],
    },
    { workspace: repoDir },
  );

  let s1Calls = 0;
  let s2Calls = 0;
  let s2Prompt = '';
  const ssRes = makeMockSessionStore({ permission: 'full' });
  const runnerRes = new WorkflowRunner({
    runsDir,
    orchStore,
    sessionStore: ssRes,
    shHost: { isAvailable: () => false },
    runCommand: async ({ cmd }) => {
      if (cmd.includes('first')) {
        s1Calls++;
        return { ok: true, output: 'OUT_FROM_S1', summary: 'exit 0' };
      }
      return { ok: true, output: 'OUT_FROM_S3', summary: 'exit 0' };
    },
    runAgent: async ({ prompt }) => {
      s2Calls++;
      s2Prompt = prompt;
      if (s2Calls === 1) return { ok: false, error: 'transient agent error', out: '' };
      return { ok: true, out: 'AGENT_OK', turnId: 't_mock_2' };
    },
    getGitInfo: async () => ({ branch: 'feat/wf', head: 'abc1234', root: repoDir, githubSlug: 'o/r' }),
  });

  const rRes = await runnerRes.start({ sessionId: ssRes.session.id, workflowId: 'resume-flow-test', objective: 'ship feature', inputs: { tag: 'v2' } });
  const failRes = await runnerRes.waitUntilSettled(rRes.id);
  check(
    failRes.status === 'failed' &&
      failRes.currentStepId === 's2' &&
      s1Calls === 1 &&
      s2Prompt === `obj=ship feature tag=v2 prev=OUT_FROM_S1 br=feat/wf dir=${repoDir}`,
    'agent step expands objective/input/steps.out/branch/folder and stops on failure',
  );

  // Reload from disk via a brand-new WorkflowRunner instance and resume from failed step s2!
  const runnerRes2 = new WorkflowRunner({
    runsDir,
    orchStore,
    sessionStore: ssRes,
    shHost: { isAvailable: () => false },
    runCommand: async ({ cmd }) => {
      if (cmd.includes('first')) {
        s1Calls++;
        return { ok: true, output: 'SHOULD_NOT_RERUN', summary: 'exit 0' };
      }
      return { ok: true, output: 'OUT_FROM_S3', summary: 'exit 0' };
    },
    runAgent: async ({ prompt }) => {
      s2Calls++;
      s2Prompt = prompt;
      return { ok: true, out: 'AGENT_RECOVERED', turnId: 't_mock_3' };
    },
    getGitInfo: async () => ({ branch: 'feat/wf', head: 'abc1234', root: repoDir, githubSlug: 'o/r' }),
  });
  runnerRes2.resume(rRes.id);
  const recovered = await runnerRes2.waitUntilSettled(rRes.id);
  check(
    recovered.status === 'completed' &&
      s1Calls === 1 &&
      s2Calls === 2 &&
      recovered.outputs.s1.out === 'OUT_FROM_S1' &&
      recovered.outputs.s2.out === 'AGENT_RECOVERED' &&
      recovered.outputs.s3.out === 'OUT_FROM_S3',
    'resume() reloads run from disk, skips completed s1, preserves outputs, and finishes remaining steps',
  );

  // Verify session events emitted (start, update, end)
  const evTypes = new Set(ssRes.events.map((e) => e.type));
  check(evTypes.has('workflow.run.start') && evTypes.has('workflow.run.update') && evTypes.has('workflow.run.end'), 'emits workflow.run.start / update / end events to session stream');

  // Verify HTTP routes (workflowRoute + orchRoute)
  let status = 0;
  let body = null;
  const sendJson = (_res, code, data) => {
    status = code;
    body = data;
  };
  await workflowRoute({}, {}, new URL(`http://localhost/api/workflow-runs?sessionId=${ssRes.session.id}`), '/api/workflow-runs', 'GET', { workflows: runnerRes2, readJson: async () => ({}), sendJson });
  check(status === 200 && Array.isArray(body.runs) && body.runs.some((r) => r.id === rRes.id), 'GET /api/workflow-runs lists runs filtered by sessionId');

  await workflowRoute({}, {}, new URL(`http://localhost/api/workflow-runs/${rRes.id}`), `/api/workflow-runs/${rRes.id}`, 'GET', { workflows: runnerRes2, readJson: async () => ({}), sendJson });
  check(status === 200 && body.run && body.run.id === rRes.id && body.run.status === 'completed', 'GET /api/workflow-runs/:runId returns full run detail');

  await orchRoute({}, {}, new URL(`http://localhost/api/orchestrator/workflows?workspace=${encodeURIComponent(ROOT)}`), '/api/orchestrator/workflows', 'GET', {
    store: ssRes,
    settings: { crunchSh: true },
    orchestrator: { store: orchStore },
    shHost: { isAvailable: () => true },
    readJson: async () => ({}),
    sendJson,
    wrap: (fn) => fn(),
    backstageView: () => ({}),
  });
  check(
    status === 200 &&
      body.shAvailable === true &&
      Array.isArray(body.workflows) &&
      body.workflows.some((w) => w.id === 'project:dev-ship' && w.kind === 'pipeline' && w.requires.includes('crunch-sh')),
    'GET /api/orchestrator/workflows returns shAvailable and includes project:dev-ship with kind:"pipeline" & requires:["crunch-sh"]',
  );

  // Verify restore() converts an in-flight 'running' run into 'interrupted' and cancel() stops a waiting run
  const crashRun = {
    v: 1,
    id: 'wr-crash001-aa',
    workflowId: 'resume-flow-test',
    workflowTitle: 'Resume Test',
    kind: 'pipeline',
    sessionId: ssRes.session.id,
    workspace: repoDir,
    objective: 'recover',
    inputs: { tag: 'v3' },
    status: 'running',
    currentStepId: 's1',
    currentStepIndex: 0,
    startedAt: Date.now() - 5000,
    updatedAt: Date.now() - 5000,
    endedAt: null,
    error: null,
    errorCode: null,
    requiredExtension: null,
    outputs: {},
    steps: [
      { id: 's1', title: 'Step 1', kind: 'cmd', status: 'running', startedAt: Date.now() - 4000, endedAt: null, durationMs: null, summary: '', out: '', note: '', error: null, errorCode: null, requiredExtension: null, gate: null, wait: null },
      { id: 's2', title: 'Step 2', kind: 'agent', status: 'pending', startedAt: null, endedAt: null, durationMs: null, summary: '', out: '', note: '', error: null, errorCode: null, requiredExtension: null, gate: null, wait: null },
    ],
    workflow: {
      id: 'resume-flow-test',
      title: 'Resume Test',
      kind: 'pipeline',
      inputs: [],
      steps: [
        { id: 's1', title: 'Step 1', kind: 'cmd', cmd: 'echo first' },
        { id: 's2', title: 'Step 2', kind: 'agent', prompt: 'ok' },
      ],
      requires: [],
    },
  };
  runnerRes2.store.save(crashRun);
  const restCrash = runnerRes2.restore();
  const afterCrash = runnerRes2.get('wr-crash001-aa');
  check(restCrash.interrupted >= 1 && afterCrash.status === 'interrupted' && afterCrash.steps[0].status === 'failed', 'restore() converts stale running run to interrupted so it can be resumed');

  // Cancel a waiting timer run cleanly
  const rCancel = await runnerTimer2.start({ sessionId: ssFull.session.id, workflowId: 'wait-timer-test' });
  await runnerTimer2.waitUntilSettled(rCancel.id);
  const cancelledRun = runnerTimer2.cancel(rCancel.id);
  check(cancelledRun.status === 'cancelled' && cancelledRun.steps[0].status === 'cancelled', 'cancel() stops a waiting run cleanly');

  // ── 7. Starter workflow .crunch-code/workflows/dev-ship.json & GM tools ──
  console.log('\n[7] Starter workflow .crunch-code/workflows/dev-ship.json & GM tools');
  const devShip = orchStore.workflow('project:dev-ship', ROOT);
  check(
    !!devShip &&
      devShip.kind === 'pipeline' &&
      devShip.source === 'project' &&
      devShip.requires.includes('crunch-sh') &&
      devShip.steps.map((s) => s.kind).join(',') === 'sh_batch,agent,gate,cmd,wait' &&
      devShip.steps[2].always === true,
    'dev-ship.json loads via orchStore.workflow("project:dev-ship", ROOT) with sh_batch -> agent -> gate(always) -> cmd -> wait(ci)',
  );

  const gmTools = await import('../server/gm/tools.js');
  const gmPrompts = await import('../server/gm/prompts.js');
  const fancy = gmTools.MCP_TOOLS.filter((x) => /"(anyOf|oneOf|allOf|\$ref)"/.test(JSON.stringify(x.inputSchema))).map((x) => x.name);
  const wfRunTool = gmTools.MCP_TOOLS.find((x) => x.name === 'workflow_run');
  check(
    gmTools.NAMES.has('workflow_run') &&
      gmTools.NAMES.has('workflow_run_status') &&
      gmTools.LEVEL.workflow_run === 'normal' &&
      gmTools.LEVEL.workflow_run_status === 'read' &&
      wfRunTool &&
      wfRunTool.inputSchema.properties.dryRun &&
      wfRunTool.inputSchema.properties.dryRun.type === 'boolean' &&
      fancy.length === 0,
    'GM tools register workflow_run (with dryRun:boolean) and workflow_run_status with plain MCP schemas',
  );
  const rulesText = gmPrompts.gmRules({ tools: 'mcp' });
  check(
    rulesText.includes('workflow_run') &&
      rulesText.includes('workflow_run_status') &&
      rulesText.includes('dryRun: true') &&
      rulesText.includes('kind: "pipeline"') &&
      rulesText.includes('sh_batch'),
    'gmRules teaches GameMaster about pipeline workflows, workflow_run dryRun, gates, and crunch-sh steps',
  );

  // ── 8. dryRun: true (previewRun & HTTP route) ──────────────────────────
  console.log('\n[8] dryRun: true preview (warnings, FULL ACCESS gate skip, zero files written)');
  orchStore.setWorkflow(
    'dryrun-test',
    {
      kind: 'pipeline',
      title: 'DryRun Full Test',
      inputs: [{ key: 'env', required: true }],
      steps: [
        { id: 'bat', title: 'Checks', kind: 'sh_batch', jobs: [{ id: 'j1', cmd: 'echo {{input.env}}' }] },
        { id: 'prb', title: 'Probe', kind: 'sh_probe', target: 'http://127.0.0.1:4000/ok', wait: 2 },
        { id: 'g_soft', title: 'Soft gate', kind: 'gate', mode: 'confirm', prompt: 'Go to {{input.env}}?' },
        { id: 'g_hard', title: 'Hard gate', kind: 'gate', mode: 'confirm', always: true, prompt: 'Really?' },
        { id: 'g_pick', title: 'Choice gate', kind: 'gate', mode: 'choice', options: ['a', 'b'], prompt: 'Pick one' },
        { id: 'ag', title: 'Summarize', kind: 'agent', prompt: 'Obj={{objective}} prev={{steps.bat.out}}' },
      ],
    },
    { workspace: repoDir },
  );

  const dryRunsDir = path.join(tmpDir, 'dry-runs-empty');
  let executedAnything = false;
  const ssDryFull = makeMockSessionStore({ permission: 'full' });
  const runnerDry = new WorkflowRunner({
    runsDir: dryRunsDir,
    orchStore,
    sessionStore: ssDryFull,
    shHost: { isAvailable: () => false },
    runCommand: async () => {
      executedAnything = true;
      return { ok: true, output: '' };
    },
    runGuardedFn: async () => {
      executedAnything = true;
      return { ok: true, output: '' };
    },
    runBatchGuardedFn: async () => {
      executedAnything = true;
      return { ok: true, output: '' };
    },
    runAgent: async () => {
      executedAnything = true;
      return { ok: true, out: '' };
    },
    getGitInfo: async () => ({ branch: 'dev', head: 'abc1234', root: repoDir, githubSlug: 'o/r' }),
  });

  const pvFull = await runnerDry.previewRun({
    sessionId: ssDryFull.session.id,
    workflowId: 'dryrun-test',
    objective: 'release check',
    inputs: {}, // intentionally omit required 'env'
  });
  const byId = Object.fromEntries(pvFull.steps.map((s) => [s.id, s]));
  check(
    pvFull.shAvailable === false &&
      pvFull.permission === 'full' &&
      pvFull.workflow.id === 'dryrun-test' &&
      pvFull.workflow.requires.includes('crunch-sh') &&
      pvFull.warnings.some((w) => /crunch sh/i.test(w)) &&
      pvFull.warnings.some((w) => /Missing required input: env/.test(w)),
    'previewRun reports shAvailable:false, crunch-sh warning, and missing required input warning',
  );
  check(
    byId.bat.requiresCrunchSh === true &&
      byId.bat.blockedReason === 'crunch_sh_required' &&
      byId.prb.requiresCrunchSh === true &&
      byId.prb.blockedReason === 'crunch_sh_required' &&
      byId.ag.resolvedPrompt === 'Obj=release check prev={{steps.bat.out}}',
    'previewRun flags blocked crunch-sh steps and expands templates while preserving future step placeholders',
  );
  check(
    byId.g_soft.willSkipInFull === true &&
      byId.g_hard.willSkipInFull === false &&
      byId.g_pick.willSkipInFull === false,
    'previewRun in FULL ACCESS marks plain confirm gate willSkipInFull:true, and always:true / choice gates willSkipInFull:false',
  );

  // HTTP route POST /api/sessions/:id/workflow-run with dryRun:true -> 200 { dryRun: true, preview }
  let dryCode = 0;
  let dryBody = null;
  await workflowRoute(
    {},
    {},
    new URL(`http://localhost/api/sessions/${ssDryFull.session.id}/workflow-run`),
    `/api/sessions/${ssDryFull.session.id}/workflow-run`,
    'POST',
    {
      workflows: runnerDry,
      readJson: async () => ({ workflowId: 'dryrun-test', objective: 'preview via http', inputs: { env: 'prod' }, dryRun: true }),
      sendJson: (_res, code, data) => {
        dryCode = code;
        dryBody = data;
      },
    },
  );
  check(
    dryCode === 200 &&
      dryBody &&
      dryBody.dryRun === true &&
      dryBody.preview &&
      dryBody.preview.steps[2].resolvedPrompt === 'Go to prod?' &&
      !executedAnything &&
      !fs.existsSync(dryRunsDir),
    'POST /api/sessions/:id/workflow-run with dryRun:true returns 200 preview without executing steps or writing any run file',
  );
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
  fs.rmSync(testPath(TEST_DATA_DIR), { recursive: true, force: true });
}

console.log(`\nworkflow-pipeline-test: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
