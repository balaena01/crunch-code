// Mock-only test for SWARM API worker auto-continuation on per-turn step limit,
// runaway / turn-limit guards, voluntary idle stall detection, and shell dialect prompts.
import './lib/test-env.mjs';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { checkDataDir, testPath } from './lib/test-paths.mjs';
import { runAgentTurn } from '../server/agent.js';
import { Swarm, SWARM_DEFAULTS, STEP_LIMIT_STREAK_MAX, swarmConfig } from '../server/swarm/run.js';
import { SwarmAgent } from '../server/swarm/agent.js';
import { systemText, commandDef, wakePrompt } from '../server/swarm/prompts.js';
import { DEFAULT_CONFIG as STORE_CONFIG_DEFAULTS, OrchStore } from '../server/orchestrator/store.js';
import { trackParty, partyRead } from '../server/gm/party.js';

await checkDataDir();

let passed = 0;
let failed = 0;
function check(cond, name) {
  if (cond) {
    passed++;
    console.log(`  ok   ${name}`);
  } else {
    failed++;
    console.error(`  FAIL ${name}`);
  }
}

function makeTempWorkdir(name) {
  const dir = testPath(path.join(os.tmpdir(), `crunch-swarm-step-${name}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'sample.txt'), 'hello\n');
  return dir;
}

// ── 1. server/agent.js emits stepLimitReached: true only when maxSteps is exceeded ──
async function testAgentStepLimitFlag() {
  console.log('\n[1] server/agent.js stepLimitReached signal');
  const workdir = makeTempWorkdir('agent');
  let mode = 'limit';
  let reqCount = 0;
  let lastReqHadTools = null;

  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      reqCount++;
      const parsed = JSON.parse(body || '{}');
      lastReqHadTools = Array.isArray(parsed.tools) && parsed.tools.length > 0;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const send = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`);
      if (mode === 'limit' && reqCount <= 2) {
        send({
          choices: [{
            delta: {
              tool_calls: [{
                index: 0,
                id: `call_${reqCount}`,
                function: { name: 'list_dir', arguments: '{"path":"."}' },
              }],
            },
            finish_reason: null,
          }],
        });
        send({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] });
      } else {
        send({ choices: [{ delta: { content: 'done summary' }, finish_reason: null }] });
        send({ choices: [{ delta: {}, finish_reason: 'stop' }] });
      }
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseURL = `http://127.0.0.1:${port}/v1`;
  const ac = new AbortController();

  try {
    // Case 1A: hits maxSteps = 2 -> step 3 runs without tools -> turn.end has stepLimitReached: true
    mode = 'limit';
    reqCount = 0;
    const evsLimit = [];
    await runAgentTurn({
      config: {
        apiKey: 'mock-key',
        baseURL,
        model: 'mock-api-model',
        workspace: workdir,
        maxSteps: 2,
        permission: 'full',
        crunchSh: false,
      },
      messages: [{ role: 'user', content: 'check directory' }],
      emit: (ev) => evsLimit.push(ev),
      signal: ac.signal,
      approve: async () => 'allow',
    });
    const endLimit = evsLimit.find((e) => e.type === 'turn.end');
    check(reqCount === 3, 'maxSteps=2 runs 2 tool steps + 1 final summary step');
    check(lastReqHadTools === false, 'step past maxSteps sends no tools');
    check(Boolean(endLimit && endLimit.stepLimitReached === true), 'turn.end includes stepLimitReached: true when maxSteps is exceeded');

    // Case 1B: normal completion within maxSteps -> turn.end omits stepLimitReached
    mode = 'normal';
    reqCount = 0;
    const evsNormal = [];
    await runAgentTurn({
      config: {
        apiKey: 'mock-key',
        baseURL,
        model: 'mock-api-model',
        workspace: workdir,
        maxSteps: 2,
        permission: 'full',
        crunchSh: false,
      },
      messages: [{ role: 'user', content: 'say hi' }],
      emit: (ev) => evsNormal.push(ev),
      signal: ac.signal,
      approve: async () => 'allow',
    });
    const endNormal = evsNormal.find((e) => e.type === 'turn.end');
    check(reqCount === 1, 'normal turn finishes in 1 step');
    check(Boolean(endNormal && !endNormal.stepLimitReached), 'turn.end does not set stepLimitReached on normal completion');
  } finally {
    server.close();
    fs.rmSync(workdir, { recursive: true, force: true });
  }
}

// Helper to build a lightweight Swarm instance with real scheduler / afterTurn / modelTurn
// and a controlled mock board + mock API runner (zero git worktrees, zero real API calls).
function makeTestSwarm({ tasks, turnLimit = 0, stepsPerTurn = 4, lang = 'en', runner }) {
  const workdir = makeTempWorkdir('swarm');
  const events = [];
  const ac = new AbortController();
  const host = {
    config: () => ({ swarm: { agents: 2, turnLimit, stepsPerTurn, timeLimitMin: 0 } }),
    settings: { crunchSh: true },
    runner,
  };
  const sw = new Swarm(host, {
    s: { id: `test-${Math.random().toString(36).slice(2, 8)}`, orch: { swarm: { agents: 2 } } },
    run: { ac, abortReason: null },
    content: 'Complete task 1',
    display: { text: 'Complete task 1' },
    model: { ref: 'openai/mock-api', provider: 'openai', model: 'mock-api', label: 'Mock API' },
    uiLang: lang,
    replyLang: { mode: 'fixed', lang: { id: lang, name: lang === 'ja' ? 'Japanese' : 'English' } },
    emit: (ev) => events.push(ev),
    mode: () => 'full',
  });
  sw.place = { rootOf: () => workdir, roots: new Map([['A', { root: workdir, wt: workdir }]]) };
  sw.merger = 1;
  sw.gate = { broken: false };
  sw.boardTasks = async () => tasks.map((t) => ({ ...t }));
  sw.saveAgent = () => {};
  sw.activity = () => {};
  sw.checkpoint = () => {};
  sw.checkDue = () => false;
  sw.scratchFor = () => null;
  sw.tasks.set(1, { title: 'Implement feature', detail: '' });

  const agentA = new SwarmAgent(sw, {
    id: 'A',
    model: { ref: 'openai/mock-api', provider: 'openai', model: 'mock-api', label: 'Mock API' },
    index: 0,
  });
  sw.agents.set('A', agentA);
  sw.leader = 'A';
  sw.othersGo = true;

  return {
    sw,
    agentA,
    events,
    cleanup: () => fs.rmSync(workdir, { recursive: true, force: true }),
  };
}

// ── 2. API worker hitting maxSteps auto-continues and finishes task without using wake:remind ──
async function testAutoContinueFinishes() {
  console.log('\n[2] API worker auto-continues after stepLimitReached and finishes task');
  const tasks = [{ id: 1, owner: 'A', status: 'running', epoch: 0, deps: [] }];
  const prompts = [];
  const { sw, agentA, events, cleanup } = makeTestSwarm({
    tasks,
    lang: 'en',
    runner: async ({ messages, emit }) => {
      prompts.push(messages[messages.length - 1].content);
      if (agentA.turnN === 1) {
        emit({ type: 'tool.call', id: 'tc1', name: 'edit_file', args: '{}' });
        emit({ type: 'tool.result', id: 'tc1', ok: true, summary: 'edited', output: 'ok', ms: 1 });
        emit({ type: 'turn.end', messages: [{ role: 'assistant', content: 'Hit step limit mid-task' }], stepLimitReached: true });
      } else {
        emit({ type: 'tool.call', id: 'tc2', name: 'swarm_finish', args: '{"task":1,"ok":true}' });
        tasks[0].status = 'done';
        sw.kernelOps++;
        emit({ type: 'tool.result', id: 'tc2', ok: true, summary: 'done', output: 'ok', ms: 1 });
        emit({ type: 'turn.end', messages: [{ role: 'assistant', content: 'Finished task 1' }] });
      }
    },
  });

  try {
    sw.schedule();
    const status = await sw.ended;
    const wakes = events.filter((e) => e.type === 'swarm.agent' && e.state === 'working').map((e) => e.why);
    check(status === 'done', `Swarm finishes with status "done" (got ${status})`);
    check(agentA.turnN === 2, `Agent A ran 2 turns (got ${agentA.turnN})`);
    check(wakes.join(',') === 'start,wake:continue', `Wake sequence is start -> wake:continue (got ${wakes.join(',')})`);
    check(agentA.reminded.size === 0, 'Auto-continue does not consume wake:remind quota');
    check(/step limit/i.test(prompts[1]) && /swarm_done/.test(prompts[1]), 'Continuation prompt explains step limit and mentions swarm_done');
  } finally {
    cleanup();
  }
}

// ── 3. Auto-continue does NOT block later wake:remind if worker later idles voluntarily ──
async function testRemindPreservedAfterAutoContinue() {
  console.log('\n[3] wake:remind quota preserved after wake:continue');
  const tasks = [{ id: 1, owner: 'A', status: 'running', epoch: 0, deps: [] }];
  const { sw, agentA, events, cleanup } = makeTestSwarm({
    tasks,
    runner: async ({ emit }) => {
      if (agentA.turnN === 1) {
        emit({ type: 'tool.call', id: 'tc1', name: 'read_file', args: '{}' });
        emit({ type: 'tool.result', id: 'tc1', ok: true, summary: 'ok', output: 'ok', ms: 1 });
        emit({ type: 'turn.end', messages: [{ role: 'assistant', content: 'Paused at step limit' }], stepLimitReached: true });
      } else if (agentA.turnN === 2) {
        // Voluntary early stop without finishing task 1
        emit({ type: 'turn.end', messages: [{ role: 'assistant', content: 'Stopped early' }] });
      } else {
        tasks[0].status = 'done';
        sw.kernelOps++;
        emit({ type: 'turn.end', messages: [{ role: 'assistant', content: 'Done after remind' }] });
      }
    },
  });

  try {
    sw.schedule();
    const status = await sw.ended;
    const wakes = events.filter((e) => e.type === 'swarm.agent' && e.state === 'working').map((e) => e.why);
    check(status === 'done', `Swarm finishes with status "done" (got ${status})`);
    check(wakes.join(',') === 'start,wake:continue,wake:remind', `Wake sequence is start -> wake:continue -> wake:remind (got ${wakes.join(',')})`);
    check(agentA.reminded.has('1:0'), 'wake:remind recorded only on voluntary idle');
  } finally {
    cleanup();
  }
}

// ── 4. Runaway guard: consecutive step-limit cap & wrap-up warnings ──
async function testConsecutiveStepLimitGuard() {
  console.log('\n[4] Runaway guard: consecutive step-limit streak cap & wrap-up warnings');
  const tasks = [{ id: 1, owner: 'A', status: 'running', epoch: 0, deps: [] }];
  const prompts = [];
  const { sw, agentA, events, cleanup } = makeTestSwarm({
    tasks,
    turnLimit: 50,
    runner: async ({ messages, emit }) => {
      prompts.push(messages[messages.length - 1].content);
      emit({ type: 'tool.call', id: `tc_${agentA.turnN}`, name: 'read_file', args: '{}' });
      emit({ type: 'tool.result', id: `tc_${agentA.turnN}`, ok: true, summary: 'ok', output: 'ok', ms: 1 });
      emit({ type: 'turn.end', messages: [{ role: 'assistant', content: 'Still hitting limit' }], stepLimitReached: true });
    },
  });

  try {
    sw.schedule();
    const status = await sw.ended;
    const wakes = events.filter((e) => e.type === 'swarm.agent' && e.state === 'working').map((e) => e.why);
    const expectedTurns = STEP_LIMIT_STREAK_MAX + 1;
    check(STEP_LIMIT_STREAK_MAX === 12, `STEP_LIMIT_STREAK_MAX is 12 (got ${STEP_LIMIT_STREAK_MAX})`);
    check(status === 'left', `Swarm stops with status "left" (got ${status})`);
    check(agentA.turnN === expectedTurns, `Stopped after ${expectedTurns} turns (1 start + ${STEP_LIMIT_STREAK_MAX} continues, got ${agentA.turnN})`);
    check(!wakes.includes('wake:remind'), 'Does not add extra wake:remind after runaway guard trips');
    check(agentA.state === 'stalled', `Agent marked stalled when streak guard stops it (got ${agentA.state})`);

    // prompts[0] = turn 1 (start), prompts[k] = turn k+1 (streak k, remaining = 12 - k)
    const earlyContinue = prompts[1] || '';
    const rem2Prompt = prompts[STEP_LIMIT_STREAK_MAX - 2] || ''; // streak 10 -> remaining 2
    const rem1Prompt = prompts[STEP_LIMIT_STREAK_MAX - 1] || ''; // streak 11 -> remaining 1
    const finalPrompt = prompts[STEP_LIMIT_STREAK_MAX] || ''; // streak 12 -> remaining 0
    check(!/Only \d+ auto-continue|FINAL auto-continue/.test(earlyContinue), 'Early continue note has no wrap-up warning');
    check(rem2Prompt.includes('Only 2 auto-continue turns remain') && rem2Prompt.includes('swarm_finish'), 'remaining=2 continue note warns and nudges toward swarm_finish');
    check(rem1Prompt.includes('Only 1 auto-continue turn remains') && rem1Prompt.includes('swarm_finish'), 'remaining=1 continue note warns and nudges toward swarm_finish');
    check(finalPrompt.includes('FINAL auto-continue turn') && finalPrompt.includes('stalled') && finalPrompt.includes('swarm_finish'), 'remaining=0 continue note gives final warning before stalled');
  } finally {
    cleanup();
  }
}

// ── 5. Runaway guard: zero-progress step-limit turn stops immediately ──
async function testZeroProgressStepLimitGuard() {
  console.log('\n[5] Runaway guard: zero forward progress stops immediately');
  const tasks = [{ id: 1, owner: 'A', status: 'running', epoch: 0, deps: [] }];
  const { sw, agentA, cleanup } = makeTestSwarm({
    tasks,
    turnLimit: 50,
    runner: async ({ emit }) => {
      emit({ type: 'tool.call', id: 'tc_fail', name: 'run_command', args: '{"command":"dir"}' });
      emit({ type: 'tool.result', id: 'tc_fail', ok: false, summary: 'exit 127', output: 'not found', ms: 1 });
      emit({ type: 'turn.end', messages: [{ role: 'assistant', content: 'All commands failed' }], stepLimitReached: true });
    },
  });

  try {
    sw.schedule();
    const status = await sw.ended;
    check(status === 'left', `Swarm stops with status "left" (got ${status})`);
    check(agentA.turnN === 1, `Zero-progress step-limit turn does not auto-continue (turns: ${agentA.turnN})`);
    check(agentA.state === 'stalled', `Agent marked stalled on zero-progress step-limit turn (got ${agentA.state})`);
  } finally {
    cleanup();
  }
}

// ── 6. Global limits.turns stops auto-continuation cleanly ──
async function testGlobalTurnLimitStopsContinue() {
  console.log('\n[6] Global limits.turns stops auto-continuation cleanly');
  const tasks = [{ id: 1, owner: 'A', status: 'running', epoch: 0, deps: [] }];
  const { sw, agentA, cleanup } = makeTestSwarm({
    tasks,
    turnLimit: 2,
    runner: async ({ emit }) => {
      emit({ type: 'tool.call', id: `tc_${agentA.turnN}`, name: 'edit_file', args: '{}' });
      emit({ type: 'tool.result', id: `tc_${agentA.turnN}`, ok: true, summary: 'ok', output: 'ok', ms: 1 });
      emit({ type: 'turn.end', messages: [{ role: 'assistant', content: 'Still working' }], stepLimitReached: true });
    },
  });

  try {
    sw.schedule();
    const status = await sw.ended;
    check(status === 'limit', `Swarm ends with status "limit" (got ${status})`);
    check(sw.limitReason === 'turns', `limitReason is "turns" (got ${sw.limitReason})`);
    check(agentA.turnN === 2, `Stopped at limits.turns=2 (got ${agentA.turnN})`);
  } finally {
    cleanup();
  }
}

// ── 7. Voluntary idle (no stepLimitReached) keeps existing wake:remind -> stalled behavior ──
async function testVoluntaryIdleStallUnchanged() {
  console.log('\n[7] Voluntary idle preserves wake:remind -> stalled behavior');
  const tasks = [{ id: 1, owner: 'A', status: 'running', epoch: 0, deps: [] }];
  const { sw, agentA, events, cleanup } = makeTestSwarm({
    tasks,
    runner: async ({ emit }) => {
      emit({ type: 'turn.end', messages: [{ role: 'assistant', content: 'Idle without finishing' }] });
    },
  });

  try {
    sw.schedule();
    const status = await sw.ended;
    const wakes = events.filter((e) => e.type === 'swarm.agent' && e.state === 'working').map((e) => e.why);
    check(status === 'left', `Swarm stops with status "left" (got ${status})`);
    check(wakes.join(',') === 'start,wake:remind', `Wake sequence is start -> wake:remind (got ${wakes.join(',')})`);
    check(agentA.state === 'stalled', `Voluntary idle after remind is marked stalled (got ${agentA.state})`);
  } finally {
    cleanup();
  }
}

// ── 8. Shell dialect clarity in prompts and commandDef ──
function testShellDialectPrompts() {
  console.log('\n[8] Shell dialect clarity in SWARM prompts');
  const jaSh = systemText('ja', { lease: 180000, crunchSh: true });
  const enSh = systemText('en', { lease: 180000, crunchSh: true });
  const jaNoSh = systemText('ja', { lease: 180000, crunchSh: false });
  const defSh = commandDef({ crunchSh: true });
  const defNoSh = commandDef({ crunchSh: false });
  const wakeJa = wakePrompt('ja', '[Swarm → A]\n- note', { continued: true });
  const wakeEn = wakePrompt('en', '[Swarm → A]\n- note', { continued: true });

  check(jaSh.includes('POSIX') && jaSh.includes('crunch-sh') && jaSh.includes('cmd.exe'), 'ja systemText clarifies POSIX crunch-sh and warns against cmd.exe');
  check(enSh.includes('POSIX') && enSh.includes('crunch-sh') && enSh.includes('cmd.exe'), 'en systemText clarifies POSIX crunch-sh and warns against cmd.exe');
  check(!jaNoSh.includes('crunch-sh'), 'systemText omits crunch-sh line when crunchSh is false');
  check(defSh.function.description.includes('POSIX') && defSh.function.description.includes('crunch-sh'), 'commandDef({ crunchSh: true }) documents POSIX crunch-sh');
  check(!defNoSh.function.description.includes('crunch-sh'), 'commandDef({ crunchSh: false }) omits crunch-sh note');
  check(wakeJa.includes('ステップ上限') && wakeJa.includes('swarm_done'), 'ja wakePrompt(continued) mentions step limit and swarm_done');
  check(/step limit/i.test(wakeEn) && wakeEn.includes('swarm_done'), 'en wakePrompt(continued) mentions step limit and swarm_done');
}

// ── 9. Raised stepsPerTurn defaults & limits (80 default, 300 max) ──
function testStepsPerTurnLimits() {
  console.log('\n[9] Raised stepsPerTurn defaults & clamp limits');
  check(SWARM_DEFAULTS.stepsPerTurn === 80, `SWARM_DEFAULTS.stepsPerTurn is 80 (got ${SWARM_DEFAULTS.stepsPerTurn})`);
  check(STORE_CONFIG_DEFAULTS.swarm.stepsPerTurn === 80, `store CONFIG_DEFAULTS.swarm.stepsPerTurn is 80 (got ${STORE_CONFIG_DEFAULTS.swarm.stepsPerTurn})`);
  check(swarmConfig({}).stepsPerTurn === 80, 'swarmConfig defaults stepsPerTurn to 80');
  check(swarmConfig({ swarm: { stepsPerTurn: 300 } }).stepsPerTurn === 300, 'swarmConfig accepts stepsPerTurn=300');
  check(swarmConfig({ swarm: { stepsPerTurn: 301 } }).stepsPerTurn === 80, 'swarmConfig rejects stepsPerTurn=301 back to default 80');
  check(swarmConfig({ swarm: { stepsPerTurn: 4 } }).stepsPerTurn === 4, 'swarmConfig keeps min stepsPerTurn=4');

  const store = new OrchStore();
  const base = { ...STORE_CONFIG_DEFAULTS.swarm };
  check(store.cleanSwarm({ ...base, stepsPerTurn: 300 }).stepsPerTurn === 300, 'OrchStore.cleanSwarm accepts stepsPerTurn=300');
  let rejected301 = false;
  try {
    store.cleanSwarm({ ...base, stepsPerTurn: 301 });
  } catch {
    rejected301 = true;
  }
  check(rejected301, 'OrchStore.cleanSwarm rejects stepsPerTurn=301');
}

// ── 10. GM party.js stalled notice formats { ref, label } model without [object Object] ──
function testGmPartyModelFormatting() {
  console.log('\n[10] server/gm/party.js formats object model safely');
  const run = { kind: 'swarm' };
  trackParty(run, {
    type: 'swarm.start',
    id: 's123456',
    goal: 'audit',
    timeLimitMin: 60,
    agents: [
      { id: 'A', model: { ref: 'zai/glm-5.3', label: 'GLM 5.3 Red' } },
      { id: 'B', model: { ref: 'openai/gpt-5' } },
      { id: 'C', model: 'MOCK' },
    ],
  });
  const nA = trackParty(run, { type: 'swarm.agent', agent: 'A', state: 'stalled' });
  const nB = trackParty(run, { type: 'swarm.agent', agent: 'B', state: 'stalled' });
  const nC = trackParty(run, { type: 'swarm.agent', agent: 'C', state: 'stalled' });
  // Also verify resilience if an object was stored directly on p.agents
  run.party.agents.set('D', { id: 'D', model: { ref: 'zai/glm-5.3', label: 'GLM Direct' }, state: 'working', pct: null, near: false });
  const nD = trackParty(run, { type: 'swarm.agent', agent: 'D', state: 'stalled' });
  const view = partyRead({}, { id: 'sess1' }, { ...run, events: [] });

  check(nA.length === 1 && nA[0].detail === 'A (GLM 5.3 Red)' && !nA[0].detail.includes('[object Object]'), `stalled notice uses model.label (${nA[0] && nA[0].detail})`);
  check(nB.length === 1 && nB[0].detail === 'B (openai/gpt-5)', `stalled notice falls back to model.ref (${nB[0] && nB[0].detail})`);
  check(nC.length === 1 && nC[0].detail === 'C (MOCK)', `stalled notice keeps string model (${nC[0] && nC[0].detail})`);
  check(nD.length === 1 && nD[0].detail === 'D (GLM Direct)', `stalled notice handles raw object model safely (${nD[0] && nD[0].detail})`);
  check(view && view.agents.find((a) => a.id === 'A').model === 'GLM 5.3 Red' && view.agents.find((a) => a.id === 'D').model === 'GLM Direct', 'partyRead exposes model names as clean strings');
}

await testAgentStepLimitFlag();
await testAutoContinueFinishes();
await testRemindPreservedAfterAutoContinue();
await testConsecutiveStepLimitGuard();
await testZeroProgressStepLimitGuard();
await testGlobalTurnLimitStopsContinue();
await testVoluntaryIdleStallUnchanged();
testShellDialectPrompts();
testStepsPerTurnLimits();
testGmPartyModelFormatting();

console.log(`\nSummary: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
