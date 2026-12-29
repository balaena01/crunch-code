// Mock-only test for SWARM API worker auto-continuation on per-turn step limit,
// runaway / turn-limit guards, voluntary idle stall detection, and shell dialect prompts.
import './lib/test-env.mjs';
import fs from 'node:fs';
import http from 'node:http';
import { getEventListeners } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import { checkDataDir, testPath } from './lib/test-paths.mjs';
import { runAgentTurn } from '../server/agent.js';
import { Settings } from '../server/settings.js';
import { swarmLimits } from '../server/swarm/limits.js';
import { Swarm, SWARM_DEFAULTS, STEP_LIMIT_STREAK_MAX, swarmConfig } from '../server/swarm/run.js';
import { SwarmAgent } from '../server/swarm/agent.js';
import { systemText, commandDef, wakePrompt } from '../server/swarm/prompts.js';
import { DEFAULT_CONFIG as STORE_CONFIG_DEFAULTS, ORCH_DIR, OrchStore } from '../server/orchestrator/store.js';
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
async function runMockSteps(maxSteps, toolSteps) {
  const workdir = makeTempWorkdir('agent');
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
      if (reqCount <= toolSteps) {
        send({
          choices: [{
            delta: {
              tool_calls: [{
                index: 0,
                id: `call_${reqCount}`,
                function: { name: 'mock_step', arguments: '{}' },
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
    const events = [];
    await runAgentTurn({
      config: {
        apiKey: 'mock-key',
        baseURL,
        model: 'mock-api-model',
        workspace: workdir,
        maxSteps,
        permission: 'full',
        crunchSh: false,
        extraTools: [{
          def: { type: 'function', function: { name: 'mock_step', parameters: { type: 'object', properties: {} } } },
          run: async () => ({ ok: true, summary: 'done', output: 'done' }),
        }],
      },
      messages: [{ role: 'user', content: 'run mock steps' }],
      emit: (ev) => events.push(ev),
      signal: ac.signal,
      approve: async () => 'allow',
    });
    return { reqCount, lastReqHadTools, events, end: events.find((e) => e.type === 'turn.end'), listeners: getEventListeners(ac.signal, 'abort').length };
  } finally {
    server.close();
    fs.rmSync(workdir, { recursive: true, force: true });
  }
}

async function testAgentStepLimitFlag() {
  console.log('\n[1] server/agent.js stepLimitReached signal');
  const limited = await runMockSteps(2, 2);
  check(limited.reqCount === 3, 'maxSteps=2 runs 2 tool steps + 1 final summary step');
  check(limited.lastReqHadTools === false, 'step past maxSteps sends no tools');
  check(limited.end?.stepLimitReached === true, 'turn.end includes stepLimitReached: true when maxSteps is exceeded');
  const normal = await runMockSteps(2, 0);
  check(normal.reqCount === 1, 'normal turn finishes in 1 step');
  check(normal.end && !normal.end.stepLimitReached, 'turn.end does not set stepLimitReached on normal completion');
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

// ── 9. Optional per-turn step limit ──
async function testStepsPerTurnLimits() {
  console.log('\n[9] Swarm step defaults and bounds');
  const store = new OrchStore();
  const base = STORE_CONFIG_DEFAULTS.swarm;
  check(SWARM_DEFAULTS.stepsPerTurn === 0 && base.stepsPerTurn === 0 && swarmConfig({}).stepsPerTurn === 0, 'Swarm defaults to unlimited steps');
  for (const stepsPerTurn of [0, 4, 80, 1000]) {
    check(swarmConfig({ swarm: { stepsPerTurn } }).stepsPerTurn === stepsPerTurn &&
      store.cleanSwarm({ ...base, stepsPerTurn }).stepsPerTurn === stepsPerTurn, `runtime and store accept ${stepsPerTurn}`);
  }
  for (const stepsPerTurn of [null, '']) {
    check(store.cleanSwarm({ ...base, stepsPerTurn }).stepsPerTurn === 0, 'clearing the field removes the limit');
  }
  for (const stepsPerTurn of [3, 5.7, 1001]) {
    let rejected = false;
    try { store.cleanSwarm({ ...base, stepsPerTurn }); } catch (e) { rejected = e.key === 'err.orch.range'; }
    check(rejected && swarmConfig({ swarm: { stepsPerTurn } }).stepsPerTurn === 0, `store rejects ${stepsPerTurn} and runtime falls back to 0`);
  }

  const read = fs.readFileSync;
  const configFile = path.join(ORCH_DIR, 'config.json');
  for (const [v, stepsPerTurn, expected] of [[undefined, 80, 0], [2, 80, 0], [2, 40, 40], [3, 80, 80]]) {
    const saved = JSON.stringify({ v, linkIgnoredDirs: [], swarm: { stepsPerTurn } });
    fs.readFileSync = (file, ...args) => file === configFile ? saved : read(file, ...args);
    try {
      const cfg = store.config;
      check(cfg.swarm.stepsPerTurn === expected && (v === undefined ? cfg.linkIgnoredDirs.length > 0 : cfg.linkIgnoredDirs.length === 0),
        `config v${v ?? 'unset'} reads ${stepsPerTurn} as ${expected} and respects the v2 folder rule`);
    } finally {
      fs.readFileSync = read;
    }
  }

  const record = {
    goal: 'resume', cfg: SWARM_DEFAULTS, models: Array(100).fill('mock/worker'), tasks: [], criteria: [],
    limits: swarmLimits(SWARM_DEFAULTS, 100), turns: 1, activeMs: 0, clock: 0, savedAt: Date.now(),
  };
  const resumed = new Swarm({ config: () => ({}) }, {
    s: { id: 'resume' }, run: { ac: new AbortController() }, content: record.goal, resume: { record, dump: { now: 0 } },
  });
  const signals = [resumed.ac.signal, resumed.stopAc.signal];
  const listeners = Array.from({ length: 800 }, () => () => {});
  let warned = false;
  const onWarning = (e) => {
    if (e.name === 'MaxListenersExceededWarning' && signals.includes(e.target)) warned = true;
  };
  process.on('warning', onWarning);
  try {
    for (const signal of signals) for (const fn of listeners) signal.addEventListener('abort', fn);
    await new Promise(setImmediate);
    check(resumed.n === 100 && !warned, 'resuming 100 agents supports 800 listeners on both abort signals');
  } finally {
    process.off('warning', onWarning);
    for (const signal of signals) for (const fn of listeners) signal.removeEventListener('abort', fn);
  }
}

// ── 10. Unlimited ordinary turns and Swarm turns ──
async function testUnlimitedTurns() {
  console.log('\n[10] Unlimited steps and turns');
  const result = await runMockSteps(0, 15);
  const tools = result.events.filter((ev) => ev.type === 'tool.result' && ev.ok);
  check(tools.length === 15, `maxSteps=0 completes 15 tool steps (got ${tools.length})`);
  check(result.reqCount === 16 && result.lastReqHadTools, `tools stay available through request 16 (got ${result.reqCount})`);
  check(result.end && !result.end.stepLimitReached && result.end.messages.at(-1)?.content === 'done summary', 'ordinary turn completes normally');
  check(result.listeners === 0, 'completed steps release their abort listeners');

  const previous = process.env.CRUNCH_MAX_STEPS;
  delete process.env.CRUNCH_MAX_STEPS;
  try {
    const settings = new Settings();
    settings.save = () => {};
    check(settings.maxSteps === 0, 'Settings defaults to unlimited steps');
    for (const value of [200, 0, 1000, null, 1, '']) {
      settings.setMaxSteps(value);
      check(settings.maxSteps === Number(value), `setMaxSteps accepts ${JSON.stringify(value)}`);
    }
    for (const value of [5.7, -1, 1001, NaN]) {
      let rejected = false;
      try { settings.setMaxSteps(value); } catch (e) { rejected = e.key === 'err.maxStepsRange'; }
      check(rejected && settings.maxSteps === 0, `setMaxSteps rejects ${value} without changing the setting`);
    }
  } finally {
    if (previous !== undefined) process.env.CRUNCH_MAX_STEPS = previous;
  }

  check(swarmLimits({ ...SWARM_DEFAULTS, turnLimit: 0 }, 2).turns === 0, 'zero turn limit stays unlimited');
  const tasks = [{ id: 1, owner: 'A', status: 'running', epoch: 0, deps: [] }];
  const { sw, cleanup } = makeTestSwarm({
    tasks, turnLimit: 0, stepsPerTurn: 0,
    runner: async ({ emit, maxSteps }) => {
      check(maxSteps === 0, 'Swarm passes zero steps to the worker');
      tasks[0].status = 'done';
      sw.kernelOps++;
      emit({ type: 'turn.end', messages: [{ role: 'assistant', content: 'Done' }] });
    },
  });
  try {
    sw.turnCount = 40; // already at the former automatic limit for two agents
    sw.schedule();
    const status = await sw.ended;
    check(status === 'done' && sw.turnCount === 41 && !sw.limitReason, 'Swarm finishes past the old turn limit');
  } finally {
    cleanup();
  }
}

// ── 11. GM party.js stalled notice formats { ref, label } model without [object Object] ──
function testGmPartyModelFormatting() {
  console.log('\n[11] server/gm/party.js formats object model safely');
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
await testStepsPerTurnLimits();
await testUnlimitedTurns();
testGmPartyModelFormatting();

console.log(`\nSummary: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
