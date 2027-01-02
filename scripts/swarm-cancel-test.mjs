// Mock-only unit test for swarm_cancel, dependent task protection, preCancelled vs endNow unfinished
// cleanup distinction, check / verifyGoal execution, resume restoration, prompt alignment, and GM party summary.
import './lib/test-env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { checkDataDir, testPath } from './lib/test-paths.mjs';
import { Gate } from '../server/kernel/gate.js';
import { Swarm, normRel, coveredNorm } from '../server/swarm/run.js';
import { GitPlace } from '../server/swarm/files.js';
import { SwarmAgent } from '../server/swarm/agent.js';
import { TOOLS, systemText, harnessRules } from '../server/swarm/prompts.js';
import { MCP_TOOLS, isSwarmTool, swarmKit } from '../server/swarm/mcp.js';
import { inspectResume, folderStamp, journal } from '../server/swarm/resume.js';
import { writeSwarmRecord } from '../server/swarm/events.js';
import { detect } from '../server/orchestrator/worktree.js';
import { trackParty, partyProgress, partyEnd, partyEndLine } from '../server/gm/party.js';

await checkDataDir();

let passed = 0;
let failed = 0;
function check(cond, name, detail = '') {
  if (cond) {
    passed++;
    console.log(`  ok   ${name}`);
  } else {
    failed++;
    console.error(`  FAIL ${name}${detail ? ` :: ${detail}` : ''}`);
  }
}

function makeTempDir(tag) {
  const dir = testPath(path.join(os.tmpdir(), `crunch-swarm-cancel-${tag}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`));
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

async function openKernelSwarm({ lang = 'en', agents = ['A', 'B', 'C'] } = {}) {
  const gate = await Gate.open('enforced');
  const events = [];
  const undone = [];
  const ac = new AbortController();
  const host = {
    config: () => ({ swarm: { agents: agents.length, turnLimit: 0, stepsPerTurn: 0, timeLimitMin: 0 } }),
    settings: { crunchSh: false },
    tokens: { revoke: () => {} },
    mouse: null,
  };
  const sw = new Swarm(host, {
    s: { id: `test-cancel-${Math.random().toString(36).slice(2, 8)}`, orch: { swarm: { agents: agents.length } } },
    run: { ac, abortReason: null, turnId: 'turn-1' },
    content: 'Build and verify feature',
    display: { text: 'Build and verify feature' },
    model: { ref: 'mock/mock-agent', provider: 'mock', model: 'mock-agent', label: 'Mock', apiKey: 'SECRET-KEY-XYZ' },
    uiLang: lang,
    replyLang: { mode: 'fixed', lang: { id: lang, name: lang === 'ja' ? 'Japanese' : 'English' } },
    emit: (ev) => events.push(ev),
    mode: () => 'full',
  });
  sw.gate = gate;
  sw.iso = { isolation: 'worktree', repo: '/tmp/repo', branch: 'main', baseCommit: '0'.repeat(40), sub: '' };
  const dirtyByAgent = new Map(agents.map((id) => [id, new Set()]));
  sw.place = {
    rootOf: (id) => `/tmp/wt-${id}`,
    roots: new Map(agents.map((id) => [id, { root: `/tmp/wt-${id}`, wt: `/tmp/wt-${id}` }])),
    undo: async (holderId, paths) => {
      undone.push({ holderId, paths: [...paths] });
      const s = dirtyByAgent.get(holderId);
      if (s) for (const p of paths) s.delete(p);
    },
    changed: async (id) => [...(dirtyByAgent.get(id) || [])],
    markDirty: (id, ...files) => {
      const s = dirtyByAgent.get(id);
      if (s) for (const f of files) s.add(f);
    },
    incoming: async () => [],
    revert: async (id, gps) => {
      const s = dirtyByAgent.get(id);
      if (s) for (const g of gps) s.delete(g);
      return gps;
    },
    gitPath: (rel) => rel,
    relOfGit: (g) => g,
    sync: async () => '',
    commitTask: async (_id, rels = []) => ({ ok: true, files: rels.length ? [...rels] : ['a.txt'], note: 'merged' }),
    wts: { sha: async () => '1'.repeat(40) },
    int: { branch: 'shared', path: '/tmp/shared' },
    finish: async () => ({ status: 'none' }),
    drop: async () => ({ status: 'none' }),
  };
  sw.lease = 180000;
  sw.saveAgent = () => {};
  sw.saveRecord = () => true;
  sw.checkpoint = () => {};
  sw.checkDue = () => false;
  sw.scratchFor = () => null;
  sw.launch = () => false;
  sw.othersGo = true;
  sw.leader = agents[0];
  for (let i = 0; i < agents.length; i++) {
    const a = new SwarmAgent(sw, {
      id: agents[i],
      model: { ref: 'mock/mock-agent', provider: 'mock', model: 'mock-agent', label: `Mock ${agents[i]}`, apiKey: 'SECRET-KEY-XYZ' },
      index: i,
    });
    a.state = i === 0 ? 'working' : 'idle';
    sw.agents.set(agents[i], a);
  }
  const p = await gate.move(['post', '@merge', 1], '@merge');
  const c = await gate.move(['claim', '@merge', p.id, 600000], '@merge');
  await gate.move(['start', '@merge', p.id, c.epoch], '@merge');
  await gate.move(['acquire', '@merge', p.id, c.epoch, 'x:merge:/tmp/repo'], '@merge');
  sw.merger = { m: p.id, epoch: c.epoch, key: 'merge:/tmp/repo' };

  return {
    sw,
    gate,
    events,
    undone,
    close: () => gate.close(),
  };
}

// ── 1. Prompts, harnessRules COMMON/Grok line sync, and MCP tool registration ──
function testPromptsAndMcp() {
  console.log('\n[1] Prompts, harnessRules alignment, and MCP registration');
  const toolDef = TOOLS.find((t) => t.function.name === 'swarm_cancel');
  const mcpDef = MCP_TOOLS.find((t) => t.name === 'swarm_cancel');
  check(!!toolDef && toolDef.function.parameters.required.join(',') === 'task,reason', 'TOOLS defines swarm_cancel with required [task, reason]');
  check(!!mcpDef && mcpDef.inputSchema.required.join(',') === 'task,reason', 'MCP_TOOLS automatically exposes swarm_cancel');
  check(!/"(anyOf|oneOf|allOf|\$ref)"/.test(JSON.stringify(mcpDef.inputSchema)), 'swarm_cancel MCP schema is flat');
  check(isSwarmTool('use_equipment:swarm_cancel'), 'isSwarmTool recognizes swarm_cancel');
  check(swarmKit({ url: 'http://127.0.0.1:1', token: 'tok' }).resolve('crunch/swarm_cancel')?.tool === 'swarm_cancel', 'swarmKit.resolve maps crunch/swarm_cancel');

  for (const lang of ['ja', 'en']) {
    const sys = systemText(lang, { lease: 180000 });
    check(sys.includes('- swarm_cancel:'), `systemText(${lang}) documents swarm_cancel`);

    const claude = harnessRules(lang, { kind: 'claude', lease: 180000 });
    const grok = harnessRules(lang, { kind: 'grok', lease: 180000 });
    const rulesHead = lang === 'ja' ? '規則:' : 'Rules:';
    const notesHead = lang === 'ja' ? '知らせ:' : 'Notes:';
    const grokNotesMarker = lang === 'ja' ? 'あなたが作業している間は、知らせは届かない' : 'nothing reaches you while you work';
    const runCmdMarker = lang === 'ja' ? 'コマンド（run_command）:' : 'Commands (run_command)';

    check(claude.includes('- swarm_cancel:') && claude.includes(rulesHead), `harnessRules(${lang}, claude) keeps swarm_cancel and ${rulesHead} (COMMON synced)`);
    check(!claude.includes(runCmdMarker), `harnessRules(${lang}, claude) does not leak run_command line from SYSTEM`);
    check(claude.includes(notesHead) && !claude.includes(grokNotesMarker), `harnessRules(${lang}, claude) keeps standard notes line`);
    check(grok.includes('- swarm_done:') && grok.includes(grokNotesMarker) && grok.includes(rulesHead), `harnessRules(${lang}, grok) replaces notes line at synced index without overwriting swarm_done`);
  }
}

// ── 2. swarm_cancel permissions, validation, dependency guard, rollback & notifications ──
async function testCancelToolBehavior() {
  console.log('\n[2] swarm_cancel validation, dependency protection, rollback, and notifications');
  const { sw, events, undone, close } = await openKernelSwarm();
  try {
    const hA = sw.handlers(sw.agent('A'));
    const hB = sw.handlers(sw.agent('B'));

    // Post tasks: t1 (base), t2 (hard dep on t1), t3 (artifact dep on t1), t4 (soft dep on t1), t5 (will be done), t6 (held by B), t7 (failed)
    await hA.swarm_post({ title: 'Base task' }); // t1
    await hA.swarm_post({ title: 'Hard dependent', deps: [{ task: 1, kind: 'hard' }] }); // t2
    await hA.swarm_post({ title: 'Artifact dependent', deps: [{ task: 1, kind: 'artifact', name: 'spec' }] }); // t3
    await hA.swarm_post({ title: 'Soft dependent', deps: [{ task: 1, kind: 'soft' }] }); // t4
    await hA.swarm_post({ title: 'Already finished task' }); // t5
    await hA.swarm_post({ title: 'Held by B task' }); // t6
    await hA.swarm_post({ title: 'Failed task' }); // t7

    // Finish t5 as done
    await hA.swarm_claim({ task: 5 });
    await hA.swarm_start({ task: 5 });
    await hA.swarm_finish({ task: 5, ok: true, summary: 'completed' });

    // Finish t7 as failed
    await hA.swarm_claim({ task: 7 });
    await hA.swarm_start({ task: 7 });
    await hA.swarm_finish({ task: 7, ok: false, summary: 'broken' });

    // B claims, starts, acquires paths on t6
    await hB.swarm_claim({ task: 6 });
    await hB.swarm_start({ task: 6 });
    await hB.swarm_acquire({ task: 6, paths: ['src/wip.js'] });
    sw.place.markDirty('B', 'src/wip.js');

    // Non-leader refusal
    const nonLeader = await hB.swarm_cancel({ task: 1, reason: 'duplicate' });
    check(!nonLeader.ok && nonLeader.summary === 'leader only' && nonLeader.output.includes('swarm_say') && nonLeader.output.includes('A'), 'non-leader is refused and guided to swarm_say leader');

    // Missing / blank reason refusal
    const blankReason = await hA.swarm_cancel({ task: 1, reason: '   \n\t  ' });
    check(!blankReason.ok && blankReason.summary === 'no reason', 'whitespace-only reason is refused');

    // Invalid task id refusal
    const badId = await hA.swarm_cancel({ task: 0, reason: 'bad' });
    check(!badId.ok && badId.summary === 'no task', 'invalid task id is refused');

    // Non-existent task refusal
    const missing = await hA.swarm_cancel({ task: 999, reason: 'missing' });
    check(!missing.ok && missing.summary === 'no such task', 'non-existent task is refused');

    // Done task refusal
    const doneRefuse = await hA.swarm_cancel({ task: 5, reason: 'revert' });
    check(!doneRefuse.ok && doneRefuse.summary === 'already done', 'done task cannot be cancelled');

    // Dependent protection: t1 is blocked by t2 (hard) and t3 (artifact), NOT t4 (soft)
    const depRefuse = await hA.swarm_cancel({ task: 1, reason: 'replaced' });
    check(!depRefuse.ok && depRefuse.summary === 'has dependents' && depRefuse.output.includes('t2') && depRefuse.output.includes('t3') && !depRefuse.output.includes('t4'),
      'hard and artifact dependents block cancel and are named (soft dep does not)', depRefuse.output);

    // Cancel t2 and t3 first, then t1 succeeds (t4 only has soft dep)
    const c2 = await hA.swarm_cancel({ task: 2, reason: 'replaced by t5' });
    const c3 = await hA.swarm_cancel({ task: 3, reason: 'obsolete' });
    const c1 = await hA.swarm_cancel({ task: 1, reason: 'superseded (key SECRET-KEY-XYZ)' });
    check(c2.ok && c3.ok && c1.ok, 'after cancelling hard/artifact dependents, base task cancels even with soft dependent');
    check(!sw.tasks.get(1).cancelled.reason.includes('SECRET-KEY-XYZ'), 'reason is scrubbed of model API key');

    // Already cancelled refusal
    const dupCancel = await hA.swarm_cancel({ task: 1, reason: 'again' });
    check(!dupCancel.ok && dupCancel.summary === 'already cancelled', 'already cancelled task is refused');

    // Cancel failed task t7 -> becomes cancelled and clears failed flag
    const c7 = await hA.swarm_cancel({ task: 7, reason: 'no longer needed after failure' });
    check(c7.ok && sw.tasks.get(7).failed === false && sw.tasks.get(7).final === true && !!sw.tasks.get(7).cancelled, 'failed task can be cancelled and clears failed flag');

    // Cancel B's held running task t6 -> kernel cancel with B, undo paths, lostPaths, addNote('lost'), swarm.lock off
    const c6 = await hA.swarm_cancel({ task: 6, reason: 'merged into another task' });
    const agentB = sw.agent('B');
    const bNotes = agentB.pending((n) => n.kind === 'lost');
    const lockOff = events.find((e) => e.type === 'swarm.lock' && e.task === 6 && e.agent === 'B' && e.on === false);
    const statusEv = events.find((e) => e.type === 'swarm.status' && e.task === 6 && e.status === 'cancelled');
    const board = await sw.board(sw.agent('A'));
    const bTask6 = board.tasks.find((t) => t.id === 6);

    check(c6.ok, 'leader can cancel another agent held running task');
    check(!sw.held.has(6), 'cancelled held task is removed from sw.held');
    check(undone.some((u) => u.holderId === 'B' && u.paths.includes('src/wip.js')), 'holder uncommitted changes on task paths are undone');
    check(agentB.lostPaths.has('src/wip.js'), 'holder lostPaths records cancelled task paths');
    check(bNotes.length === 1 && bNotes[0].text.includes('merged into another task'), 'holder receives lost note with reason');
    check(!!lockOff, 'swarm.lock off event emitted for previous holder');
    check(statusEv && statusEv.agent === 'A' && statusEv.from === 'B' && statusEv.reason === 'merged into another task' && !('undoFailed' in statusEv), 'swarm.status cancelled event carries leader, from, and reason without undoFailed on success');
    check(bTask6 && bTask6.status === 'cancelled' && bTask6.holder === null && /by A: merged into another task/.test(bTask6.cancelled || ''), 'board reflects cancelled status and reason');

    // Verify kernel actually released lock on src/wip.js so another task (t4) can acquire it!
    await hA.swarm_claim({ task: 4 });
    await hA.swarm_start({ task: 4 });
    const acq = await hA.swarm_acquire({ task: 4, paths: ['src/wip.js'] });
    check(acq.ok, 'kernel released exclusive lock on cancelled task path');
  } finally {
    close();
  }
}

// ── 3. decide() & end(): preCancelled vs endNow unfinished cleanup, check & verifyGoal ──
async function testLifecycleAndPreCancelled() {
  console.log('\n[3] decide() / end(): preCancelled vs unfinished cleanup, check, verifyGoal, tally, report, commitMessage');

  // Scenario A: 1 done + 1 preCancelled -> decide() triggers check, then end() runs verifyGoal
  {
    const { sw, events, close } = await openKernelSwarm();
    let checkCalls = 0;
    let verifyCalls = 0;
    let checkDone = false;
    sw.checkDue = () => !checkDone;
    sw.runCheck = async () => {
      checkCalls++;
      checkDone = true;
      sw.schedule();
    };
    sw.verifyGoal = async () => {
      verifyCalls++;
      return { status: 'met', results: [{ criterion: 'Feature works', verdict: 'met', evidence: 'ok' }] };
    };
    try {
      const hA = sw.handlers(sw.agent('A'));
      await hA.swarm_post({ title: 'Implement core' }); // t1
      await hA.swarm_post({ title: 'Duplicate core' }); // t2
      await hA.swarm_claim({ task: 1 });
      await hA.swarm_start({ task: 1 });
      await hA.swarm_finish({ task: 1, ok: true, summary: 'core ready' });
      await hA.swarm_cancel({ task: 2, reason: 'duplicate of t1' });

      sw.agent('A').state = 'idle';
      sw.schedule();
      const decided = await sw.ended;
      await sw.end(decided);

      const endEv = events.find((e) => e.type === 'swarm.end');
      const reportEv = events.find((e) => e.type === 'text.delta');
      const commitMsg = sw.commitMessage();

      check(decided === 'done', `decide() returns done for done + preCancelled (got ${decided})`);
      check(checkCalls === 1, `runCheck() ran once when done + preCancelled (got ${checkCalls})`);
      check(verifyCalls === 1, `verifyGoal() ran when done + preCancelled (got ${verifyCalls})`);
      check(endEv && endEv.status === 'met', `swarm.end status is met (got ${endEv?.status})`);
      check(endEv && endEv.tasks.done === 1 && endEv.tasks.failed === 0 && endEv.tasks.left === 0 && endEv.tasks.cancelled === 1,
        'tally counts done=1, failed=0, left=0, cancelled=1', JSON.stringify(endEv?.tasks));
      check(reportEv && /· t2 Duplicate core \(cancelled: duplicate of t1\)/.test(reportEv.text), 'report() shows cancelled task with reason');
      check(commitMsg.includes('Implement core') && !commitMsg.includes('Duplicate core'), 'commitMessage() excludes cancelled task');
    } finally {
      close();
    }
  }

  // Scenario B: All tasks preCancelled (0 done) -> stays 'left', skips check and verifyGoal
  {
    const { sw, events, close } = await openKernelSwarm();
    let checkCalls = 0;
    let verifyCalls = 0;
    sw.checkDue = () => true;
    sw.runCheck = async () => { checkCalls++; };
    sw.verifyGoal = async () => { verifyCalls++; return { status: 'met', results: [] }; };
    try {
      const hA = sw.handlers(sw.agent('A'));
      await hA.swarm_post({ title: 'Only task' }); // t1
      await hA.swarm_cancel({ task: 1, reason: 'not needed' });

      sw.agent('A').state = 'idle';
      sw.schedule();
      const decided = await sw.ended;
      await sw.end(decided);

      const endEv = events.find((e) => e.type === 'swarm.end');
      check(decided === 'left' && endEv?.status === 'left', `all-cancelled (0 done) stays left (decided=${decided}, end=${endEv?.status})`);
      check(checkCalls === 0 && verifyCalls === 0, 'all-cancelled skips runCheck and verifyGoal');
      check(endEv && endEv.tasks.done === 0 && endEv.tasks.left === 0 && endEv.tasks.cancelled === 1,
        'all-cancelled tally has done=0, left=0, cancelled=1', JSON.stringify(endEv?.tasks));
    } finally {
      close();
    }
  }

  // Scenario C (CRITICAL): 1 done + 1 unfinished todo -> end() cleanup cancels unfinished task in kernel,
  // MUST NOT treat it as preCancelled! Must drop status to 'left', skip verifyGoal, report left=1 with no cancelled!
  {
    const { sw, events, close } = await openKernelSwarm();
    let verifyCalls = 0;
    sw.verifyGoal = async () => { verifyCalls++; return { status: 'met', results: [] }; };
    try {
      const hA = sw.handlers(sw.agent('A'));
      await hA.swarm_post({ title: 'Finished work' }); // t1
      await hA.swarm_post({ title: 'Unfinished work' }); // t2 (stays todo)
      await hA.swarm_claim({ task: 1 });
      await hA.swarm_start({ task: 1 });
      await hA.swarm_finish({ task: 1, ok: true, summary: 'done' });

      // Even if end() is called with 'done', re-check MUST downgrade to 'left'!
      await sw.end('done');

      const endEv = events.find((e) => e.type === 'swarm.end');
      check(endEv && endEv.status === 'left', `unfinished task force-cancelled in end() downgrades status to left (got ${endEv?.status})`);
      check(verifyCalls === 0, 'verifyGoal() is skipped when unfinished task remains');
      check(endEv && endEv.tasks.done === 1 && endEv.tasks.failed === 0 && endEv.tasks.left === 1 && !('cancelled' in endEv.tasks),
        'unfinished task counts in left (not cancelled)', JSON.stringify(endEv?.tasks));
    } finally {
      close();
    }
  }

  // Scenario D: Mixed (1 done, 1 failed, 1 preCancelled, 1 unfinished running)
  {
    const { sw, events, close } = await openKernelSwarm();
    let verifyCalls = 0;
    sw.verifyGoal = async () => { verifyCalls++; return { status: 'met', results: [] }; };
    try {
      const hA = sw.handlers(sw.agent('A'));
      const hB = sw.handlers(sw.agent('B'));
      await hA.swarm_post({ title: 'Done task' }); // t1
      await hA.swarm_post({ title: 'Failed task' }); // t2
      await hA.swarm_post({ title: 'Cancelled task' }); // t3
      await hA.swarm_post({ title: 'Running task' }); // t4
      await hA.swarm_claim({ task: 1 });
      await hA.swarm_start({ task: 1 });
      await hA.swarm_finish({ task: 1, ok: true, summary: 'ok' });
      await hA.swarm_claim({ task: 2 });
      await hA.swarm_start({ task: 2 });
      await hA.swarm_finish({ task: 2, ok: false, summary: 'err' });
      await hA.swarm_cancel({ task: 3, reason: 'obsolete' });
      await hB.swarm_claim({ task: 4 });
      await hB.swarm_start({ task: 4 });

      await sw.end('left');
      const endEv = events.find((e) => e.type === 'swarm.end');
      check(verifyCalls === 0 && endEv?.status === 'left', 'mixed unfinished run ends left without verifyGoal');
      check(endEv && endEv.tasks.done === 1 && endEv.tasks.failed === 1 && endEv.tasks.left === 1 && endEv.tasks.cancelled === 1,
        'mixed tally separates done=1, failed=1, left=1, cancelled=1', JSON.stringify(endEv?.tasks));
    } finally {
      close();
    }
  }
}

// ── 4. Interrupt & Resume preserves pre-cancelled tasks ──
async function testResumePreservesCancelled() {
  console.log('\n[4] Interrupt & resume restores cancelled task metadata');
  const repo = makeTempDir('resume-repo');
  let gate = null;
  let resumedGate = null;
  try {
    execFileSync('git', ['init', '-b', 'main'], { cwd: repo, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repo, stdio: 'ignore' });
    fs.writeFileSync(path.join(repo, 'README.md'), '# test\n');
    execFileSync('git', ['add', 'README.md'], { cwd: repo, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repo, stdio: 'ignore' });
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
    const iso = await detect(repo);
    const stamp = await folderStamp(repo, iso, null);

    gate = await Gate.open('enforced');
    const runId = `s${Math.random().toString(16).slice(2, 8)}`;
    const jState = journal(runId, gate);

    const mp = await gate.move(['post', '@merge', 1], '@merge');
    const mc = await gate.move(['claim', '@merge', mp.id, 600000], '@merge');
    await gate.move(['start', '@merge', mp.id, mc.epoch], '@merge');
    const key = `merge:${iso.repo.replace(/\\/g, '/')}`;
    await gate.move(['acquire', '@merge', mp.id, mc.epoch, `x:${key}`], '@merge');

    const t1 = await gate.move(['post', 'A', 3], 'A');
    const t2 = await gate.move(['post', 'A', 3], 'A');
    const t3 = await gate.move(['post', 'A', 3], 'A');
    await gate.move(['cancel', 'A', t2.id], 'A');
    await gate.move(['cancel', 'A', t3.id], 'A');

    // Simulate t2 saved WITH meta.cancelled, and t3 saved WITHOUT meta.cancelled (crash between kernel move and checkpoint)
    const savedAt = Date.now();
    const record = {
      id: runId,
      status: 'interrupted',
      goal: 'Resume test',
      sessionId: 'sess-res',
      turnId: 'turn-res',
      repo: iso.repo,
      workspace: repo,
      folderStamp: stamp,
      sharedSeed: head,
      sharedHead: head,
      savepoint: null,
      ready: true,
      version: gate.info.version,
      journal: { ...jState },
      merger: { m: mp.id, epoch: mc.epoch, key },
      leader: 'A',
      models: ['mock/mock-agent', 'mock/mock-agent'],
      agents: [{ id: 'A', turn: 1 }, { id: 'B', turn: 0 }],
      lang: 'en',
      cfg: { agents: 2, timeLimitMin: 0, taskLimit: 20, turnLimit: 0, stepsPerTurn: 0, leaseSec: 180 },
      criteria: [],
      tasks: [
        [t1.id, { title: 'Remaining task', by: 'A', deps: [], artifacts: {}, summary: '' }],
        [t2.id, { title: 'Cancelled with meta', by: 'A', deps: [], artifacts: {}, summary: '', final: true, failed: false, cancelled: { by: 'A', reason: 'superseded', at: savedAt } }],
        [t3.id, { title: 'Cancelled before checkpoint', by: 'A', deps: [], artifacts: {}, summary: '' }],
      ],
      limits: { timeLimitMin: 0, tasks: 20, turns: 0 },
      turns: 1,
      activeMs: 100,
      clock: 100,
      savedAt,
      limitReason: null,
    };
    writeSwarmRecord(runId, record);

    const session = { id: 'sess-res', workspace: repo, permission: 'full' };
    const turn = { id: 'turn-res', kind: 'swarm', outcome: 'interrupted', events: [{ type: 'swarm.start', id: runId }] };
    const settings = { resolve: () => ({ ref: 'mock/mock-agent', provider: 'mock', ready: true }) };
    const inspected = await inspectResume(session, turn, settings, { keepGate: true });
    resumedGate = inspected.gate;

    check(inspected.resumable === true, 'inspectResume accepts interrupted Swarm with cancelled tasks', JSON.stringify(inspected));
    check(inspected.tasks?.cancelled === 2, `inspectResume reports cancelled=2 (got ${inspected.tasks?.cancelled})`);
    const restoredMap = new Map(inspected.record.tasks);
    check(restoredMap.get(t2.id)?.cancelled?.reason === 'superseded', 'inspectResume preserves saved cancelled reason');
    check(!!restoredMap.get(t3.id)?.cancelled && restoredMap.get(t3.id).final === true, 'inspectResume synthesizes meta.cancelled when journal has cancelled');

    const evs = [];
    const resumedSw = new Swarm(
      { config: () => ({}), settings: { crunchSh: false }, tokens: { revoke: () => {} } },
      { s: session, run: { ac: new AbortController() }, content: 'Resume test', emit: (e) => evs.push(e), mode: () => 'full', resume: inspected },
    );
    resumedSw.leader = 'A';
    resumedSw.showRestoredBoard();
    const restoredCancelEv = evs.find((e) => e.type === 'swarm.status' && e.task === t2.id && e.status === 'cancelled');
    check(!!resumedSw.tasks.get(t2.id)?.cancelled && !!resumedSw.tasks.get(t3.id)?.cancelled, 'resumed Swarm keeps meta.cancelled for both tasks');
    check(restoredCancelEv && restoredCancelEv.agent === 'A' && restoredCancelEv.reason === 'superseded' && restoredCancelEv.restored === true,
      'showRestoredBoard emits cancelled status with leader and reason');
  } finally {
    gate?.close();
    resumedGate?.close();
    fs.rmSync(repo, { recursive: true, force: true });
  }
}

// ── 5. server/gm/party.js handles tally.cancelled cleanly and keeps backward compat ──
function testGmPartyCancelled() {
  console.log('\n[5] server/gm/party.js cancelled tracking, partyEnd, and partyEndLine');
  const run = { kind: 'swarm' };
  trackParty(run, {
    type: 'swarm.start',
    id: 's999999',
    goal: 'test',
    agents: [{ id: 'A', model: 'MOCK' }, { id: 'B', model: 'MOCK' }],
  });
  trackParty(run, { type: 'swarm.post', task: 1, title: 'T1', agent: 'A' });
  trackParty(run, { type: 'swarm.post', task: 2, title: 'T2', agent: 'A' });
  trackParty(run, { type: 'swarm.status', task: 2, status: 'running', agent: 'B' });
  trackParty(run, { type: 'swarm.status', task: 2, status: 'cancelled', agent: 'A', from: 'B', reason: 'dup' });
  const prog = partyProgress({}, { id: 's1' }, run);
  check(prog && prog.cancelled === 1 && run.party.tasks.get('2').owner === null, 'trackParty clears owner and counts cancelled task');

  // Backward compatibility: cancelled === 0 / absent
  const eCompat = partyEnd({ swarm: { status: 'done', tasks: { done: 3, failed: 0, left: 0 }, merge: { status: 'merged', n: 2 } }, events: [] });
  check(eCompat.total === 3 && !('cancelled' in eCompat) && partyEndLine(eCompat) === 'SWARM done: 3 of 3 tasks done · merge merged (2 files)',
    'partyEnd / partyEndLine stays backward compatible when cancelled is 0', partyEndLine(eCompat));

  // With cancelled > 0
  const eWith = partyEnd({ swarm: { status: 'met', tasks: { done: 21, failed: 0, left: 0, cancelled: 1 }, merge: { status: 'merged', n: 10 } }, events: [] });
  const line = partyEndLine(eWith);
  check(eWith.total === 22 && eWith.cancelled === 1 && eWith.left === 0, 'partyEnd includes cancelled in total without inflating left', JSON.stringify(eWith));
  check(line === 'SWARM met: 21 of 22 tasks done, 1 cancelled · merge merged (10 files)', 'partyEndLine prints ", 1 cancelled" cleanly', line);
}

// ── 6. Audit #342 regressions: dep races, cancelled dep refusal, finalizing before cleanup,
//       worktree lock, blocked-task dirtyPaths undo, undo exception resilience, check-fail->fix->pass->verify, offer cleanup ──
async function testAuditRegressions() {
  console.log('\n[6] Audit #342 regressions (all 7 findings)');

  // 6a. Finding 1: Reject hard/artifact deps on cancelled tasks & serialize swarm_post/swarm_await vs swarm_cancel
  {
    const { sw, close } = await openKernelSwarm();
    try {
      const hA = sw.handlers(sw.agent('A'));
      const hB = sw.handlers(sw.agent('B'));
      await hA.swarm_post({ title: 'Cancelled base' }); // t1
      await hA.swarm_post({ title: 'Active worker task' }); // t2
      await hA.swarm_cancel({ task: 1, reason: 'obsolete' });

      const postHard = await hB.swarm_post({ title: 'Depends hard on cancelled', deps: [{ task: 1, kind: 'hard' }] });
      const postArt = await hB.swarm_post({ title: 'Depends art on cancelled', deps: [{ task: 1, kind: 'artifact', name: 'out' }] });
      const postSoft = await hB.swarm_post({ title: 'Depends soft on cancelled', deps: [{ task: 1, kind: 'soft' }] });
      check(!postHard.ok && postHard.summary === 'cancelled dependency', 'swarm_post refuses hard dependency on cancelled task');
      check(!postArt.ok && postArt.summary === 'cancelled dependency', 'swarm_post refuses artifact dependency on cancelled task');
      check(postSoft.ok, 'swarm_post allows soft dependency on cancelled task');

      await hB.swarm_claim({ task: 2 });
      await hB.swarm_start({ task: 2 });
      const awaitHard = await hB.swarm_await({ task: 2, on: 1, kind: 'hard' });
      const awaitArt = await hB.swarm_await({ task: 2, on: 1, kind: 'artifact', name: 'out' });
      check(!awaitHard.ok && awaitHard.summary === 'cancelled dependency', 'swarm_await refuses hard dependency on cancelled task');
      check(!awaitArt.ok && awaitArt.summary === 'cancelled dependency', 'swarm_await refuses artifact dependency on cancelled task');

      // Concurrency race 1: swarm_cancel(t4) vs swarm_post(deps: [hard:t4])
      await hA.swarm_post({ title: 'Race target post' }); // t4
      const [rCancel1, rPost1] = await Promise.all([
        hA.swarm_cancel({ task: 4, reason: 'race cancel' }),
        hB.swarm_post({ title: 'Race dep post', deps: [{ task: 4, kind: 'hard' }] }),
      ]);
      check(!(rCancel1.ok && rPost1.ok) && (rCancel1.ok || rPost1.ok),
        `concurrent swarm_cancel and swarm_post(hard dep) never both succeed (cancel=${rCancel1.ok}, post=${rPost1.ok})`);

      // Concurrency race 2: swarm_cancel(t5) vs swarm_await(t2, on: t5)
      const posted5 = await hA.swarm_post({ title: 'Race target await' });
      const id5 = Number(posted5.output.match(/Posted task (\d+)/)[1]);
      const [rCancel2, rAwait2] = await Promise.all([
        hA.swarm_cancel({ task: id5, reason: 'race cancel await' }),
        hB.swarm_await({ task: 2, on: id5, kind: 'hard' }),
      ]);
      check(!(rCancel2.ok && rAwait2.ok) && (rCancel2.ok || rAwait2.ok),
        `concurrent swarm_cancel and swarm_await never both succeed (cancel=${rCancel2.ok}, await=${rAwait2.ok})`);
    } finally {
      close();
    }
  }

  // 6b. Finding 2: end() persists finalizing=true ('finishing') BEFORE cleanup kernel cancel moves;
  //     cancelTask calls checkpoint() immediately; resume rejects finalizing and contradictory meta.cancelled
  {
    const { sw, gate, close } = await openKernelSwarm();
    const order = [];
    let checkpoints = 0;
    sw.checkpoint = () => { checkpoints++; };
    sw.saveRecord = (st) => {
      order.push(`saveRecord:${st}:finalizing=${!!sw.finalizing}`);
      return true;
    };
    const origMove = gate.move.bind(gate);
    gate.move = (fields, note) => {
      if (Array.isArray(fields) && fields[0] === 'cancel') order.push(`kernel:cancel:${fields[2]}`);
      return origMove(fields, note);
    };
    try {
      const hA = sw.handlers(sw.agent('A'));
      await hA.swarm_post({ title: 'Done work' }); // t1
      await hA.swarm_post({ title: 'Explicit cancel' }); // t2
      await hA.swarm_post({ title: 'Unfinished work' }); // t3
      await hA.swarm_claim({ task: 1 });
      await hA.swarm_start({ task: 1 });
      await hA.swarm_finish({ task: 1, ok: true, summary: 'done' });
      const beforeCp = checkpoints;
      await hA.swarm_cancel({ task: 2, reason: 'explicit' });
      check(checkpoints > beforeCp, 'cancelTask calls checkpoint() immediately after recording meta.cancelled');

      order.length = 0;
      await sw.end('left');
      const finIdx = order.indexOf('saveRecord:finishing:finalizing=true');
      const cancelIdx = order.indexOf('kernel:cancel:3');
      check(finIdx >= 0 && cancelIdx > finIdx,
        `end() persists finalizing=true before cleanup kernel cancel (${JSON.stringify(order)})`);
    } finally {
      close();
    }

    // Resume rejects finalizing=true and contradictory meta.cancelled (status != cancelled)
    const repo = makeTempDir('resume-audit');
    let g2 = null;
    try {
      execFileSync('git', ['init', '-b', 'main'], { cwd: repo, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repo, stdio: 'ignore' });
      fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n');
      execFileSync('git', ['add', 'a.txt'], { cwd: repo, stdio: 'ignore' });
      execFileSync('git', ['commit', '-m', 'init'], { cwd: repo, stdio: 'ignore' });
      const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
      const iso = await detect(repo);
      const stamp = await folderStamp(repo, iso, null);
      g2 = await Gate.open('enforced');
      const runId = `s${Math.random().toString(16).slice(2, 8)}`;
      const jState = journal(runId, g2);
      const mp = await g2.move(['post', '@merge', 1], '@merge');
      const mc = await g2.move(['claim', '@merge', mp.id, 600000], '@merge');
      await g2.move(['start', '@merge', mp.id, mc.epoch], '@merge');
      const key = `merge:${iso.repo.replace(/\\/g, '/')}`;
      await g2.move(['acquire', '@merge', mp.id, mc.epoch, `x:${key}`], '@merge');
      const t1 = await g2.move(['post', 'A', 3], 'A');
      const baseRec = {
        id: runId, status: 'interrupted', goal: 'Audit resume', sessionId: 'sess-a', turnId: 'turn-a',
        repo: iso.repo, workspace: repo, folderStamp: stamp, sharedSeed: head, sharedHead: head,
        savepoint: null, ready: true, version: g2.info.version, journal: { ...jState },
        merger: { m: mp.id, epoch: mc.epoch, key }, leader: 'A',
        models: ['mock/mock-agent', 'mock/mock-agent'], agents: [{ id: 'A', turn: 1 }, { id: 'B', turn: 0 }],
        lang: 'en', cfg: { agents: 2, timeLimitMin: 0, taskLimit: 20, turnLimit: 0, stepsPerTurn: 0, leaseSec: 180 },
        criteria: [], limits: { timeLimitMin: 0, tasks: 20, turns: 0 }, turns: 1, activeMs: 10, clock: 10, savedAt: Date.now(), limitReason: null,
      };
      const session = { id: 'sess-a', workspace: repo, permission: 'full' };
      const turn = { id: 'turn-a', kind: 'swarm', outcome: 'interrupted', events: [{ type: 'swarm.start', id: runId }] };
      const settings = { resolve: () => ({ ref: 'mock/mock-agent', provider: 'mock', ready: true }) };

      // Case 1: finalizing=true is rejected
      writeSwarmRecord(runId, { ...baseRec, finalizing: true, tasks: [[t1.id, { title: 'T1', by: 'A', deps: [], artifacts: {}, summary: '' }]] });
      const resFin = await inspectResume(session, turn, settings);
      check(!resFin.resumable && resFin.reason === 'finalizing', 'inspectResume rejects finalizing run interrupted during end() cleanup');

      // Case 2: meta.cancelled set on non-cancelled kernel task is rejected as inconsistent state
      writeSwarmRecord(runId, { ...baseRec, finalizing: false, tasks: [[t1.id, { title: 'T1', by: 'A', deps: [], artifacts: {}, summary: '', cancelled: { by: 'A', reason: 'fake', at: 1 } }]] });
      const resBad = await inspectResume(session, turn, settings);
      check(!resBad.resumable && resBad.reason === 'state', 'inspectResume rejects meta.cancelled when kernel task is not cancelled');
    } finally {
      g2?.close();
      fs.rmSync(repo, { recursive: true, force: true });
    }
  }

  // 6c. Finding 3: Agent worktree lock serializes cancelTask undo() against holder's concurrent swarm_acquire
  {
    const { sw, close } = await openKernelSwarm();
    const timeline = [];
    let releaseUndo;
    const undoStarted = new Promise((r) => { sw._onUndoStart = r; });
    const undoGate = new Promise((r) => { releaseUndo = r; });
    sw.place.undo = async (holderId, paths) => {
      timeline.push(`undo:start:${holderId}:${paths.join(',')}`);
      sw._onUndoStart();
      await undoGate;
      timeline.push(`undo:end:${holderId}:${paths.join(',')}`);
    };
    sw.place.sync = async (id) => {
      timeline.push(`sync:${id}`);
      return '';
    };
    try {
      const hA = sw.handlers(sw.agent('A'));
      const hB = sw.handlers(sw.agent('B'));
      await hA.swarm_post({ title: 'B task 1' }); // t1
      await hA.swarm_post({ title: 'B task 2' }); // t2
      await hB.swarm_claim({ task: 1 });
      await hB.swarm_start({ task: 1 });
      await hB.swarm_acquire({ task: 1, paths: ['src/race.js'] });
      sw.place.markDirty('B', 'src/race.js');
      await hB.swarm_claim({ task: 2 });
      await hB.swarm_start({ task: 2 });
      timeline.length = 0;

      const cancelP = hA.swarm_cancel({ task: 1, reason: 'replaced' });
      await undoStarted;
      // While undo() is still running, B tries to acquire the same path for t2
      const acqP = hB.swarm_acquire({ task: 2, paths: ['src/race.js'] });
      await new Promise((r) => setTimeout(r, 30));
      check(!timeline.some((x) => x === 'sync:B'), 'B swarm_acquire waits while cancelTask undo() holds B worktree lock');
      releaseUndo();
      const [cRes, aRes] = await Promise.all([cancelP, acqP]);
      const undoEndIdx = timeline.indexOf('undo:end:B:src/race.js');
      const syncIdx = timeline.indexOf('sync:B');
      check(cRes.ok && aRes.ok && undoEndIdx >= 0 && syncIdx > undoEndIdx,
        `cancelTask undo finishes strictly before B reacquires path (${JSON.stringify(timeline)})`);
    } finally {
      close();
    }
  }

  // 6d. Finding 4: swarm_await -> blocked -> swarm_cancel undoes pre-await dirtyPaths without touching other held task's paths
  {
    const { sw, undone, close } = await openKernelSwarm();
    try {
      const hA = sw.handlers(sw.agent('A'));
      const hB = sw.handlers(sw.agent('B'));
      await hA.swarm_post({ title: 'Awaiting task' }); // t1
      await hA.swarm_post({ title: 'Wait target' }); // t2
      await hA.swarm_post({ title: 'Other B task' }); // t3
      await hB.swarm_claim({ task: 1 });
      await hB.swarm_start({ task: 1 });
      await hB.swarm_acquire({ task: 1, paths: ['src/only-t1.js', 'src/reused-by-t3.js'] });
      sw.place.markDirty('B', 'src/only-t1.js', 'src/reused-by-t3.js');
      // B awaits t2 -> t1 becomes blocked and t1.paths is cleared, but dirtyPaths persists!
      const aw = await hB.swarm_await({ task: 1, on: 2, kind: 'hard' });
      check(aw.ok && sw.tasks.get(1).paths.size === 0 && sw.tasks.get(1).dirtyPaths.size === 2,
        'swarm_await clears active paths while preserving dirtyPaths');

      // B now takes t3 and acquires src/reused-by-t3.js
      await hB.swarm_claim({ task: 3 });
      await hB.swarm_start({ task: 3 });
      await hB.swarm_acquire({ task: 3, paths: ['src/reused-by-t3.js'] });

      // Leader cancels blocked t1
      const c1 = await hA.swarm_cancel({ task: 1, reason: 'obsolete while blocked' });
      const undoRec = undone[undone.length - 1];
      check(c1.ok && undoRec && undoRec.holderId === 'B' && undoRec.paths.includes('src/only-t1.js') && !undoRec.paths.includes('src/reused-by-t3.js'),
        'cancelling blocked task undoes pre-await dirty path while preserving path held by another active task', JSON.stringify(undoRec));
      check(sw.agent('B').lostPaths.has('src/only-t1.js') && !sw.agent('B').lostPaths.has('src/reused-by-t3.js'),
        'lostPaths records only undone path, not path held by active task');
    } finally {
      close();
    }
  }

  // 6e. Finding 5 & 7: sw.place.undo() throwing still completes metadata/checkpoint/events/notes AND clears offers
  {
    const { sw, events, close } = await openKernelSwarm();
    let checkpoints = 0;
    sw.checkpoint = () => { checkpoints++; };
    sw.place.undo = async () => { throw new Error('EPERM: file locked'); };
    try {
      const hA = sw.handlers(sw.agent('A'));
      const hB = sw.handlers(sw.agent('B'));
      await hA.swarm_post({ title: 'Locked file task' }); // t1
      await hB.swarm_claim({ task: 1 });
      await hB.swarm_start({ task: 1 });
      await hB.swarm_acquire({ task: 1, paths: ['locked.txt'] });
      sw.place.markDirty('B', 'locked.txt');
      // Set stale offers (Finding 7)
      sw.agent('C').offer = 1;
      sw.offered.set(1, new Set(['C']));

      const cpBefore = checkpoints;
      const res = await hA.swarm_cancel({ task: 1, reason: 'replaced' });
      const meta = sw.tasks.get(1);
      const lockOff = events.find((e) => e.type === 'swarm.lock' && e.task === 1 && e.agent === 'B' && e.on === false);
      const stEv = events.find((e) => e.type === 'swarm.status' && e.task === 1 && e.status === 'cancelled');
      const bNote = sw.agent('B').pending((n) => n.kind === 'lost');

      check(res.ok && /EPERM: file locked/.test(res.output), 'undo() failure still completes cancel and reports warning in output');
      check(!!meta.cancelled && meta.final === true && meta.failed === false && meta.paths.size === 0 && meta.dirtyPaths.size === 0,
        'meta.cancelled, final, failed, paths, dirtyPaths updated despite undo() error');
      check(checkpoints > cpBefore && !!lockOff && !!stEv && stEv.undoFailed === true && bNote.length === 1 && /EPERM: file locked/.test(bNote[0].text),
        'checkpoint, swarm.lock off, swarm.status cancelled (undoFailed: true), and holder lost note all run despite undo() error');
      check(sw.errors.some((e) => /undo t1 failed/.test(e.message)), 'undo() error is recorded in sw.errors');
      check(sw.agent('C').offer === null && !sw.offered.has(1), 'Finding 7: agent offer and sw.offered cleared on cancel');
    } finally {
      close();
    }
  }

  // 6f. Finding 6: check fails -> fix task posted -> fix task finishes -> sharedHead advances -> 2nd check passes -> verifyGoal()
  {
    const { sw, gate, events, close } = await openKernelSwarm();
    let headSeq = 0;
    sw.place.wts = { sha: async () => String(++headSeq).repeat(40).slice(0, 40) };
    sw.check = { command: 'node check.mjs', by: 'leader' };
    // Restore real checkDue (do not stub it!)
    delete sw.checkDue;
    let checkCalls = 0;
    let verifyCalls = 0;
    let fixTaskId = null;
    sw.runCheck = async () => {
      checkCalls++;
      sw.checking = true;
      if (checkCalls === 1) {
        sw.checks.push({ command: 'node check.mjs', by: 'leader', head: sw.sharedHead, ok: false, code: 1, round: 0, output: 'assert failed', ms: 10, at: Date.now() });
        sw.fixRounds++;
        const p = await gate.move(['post', '@check', 3], '@check');
        fixTaskId = p.id;
        sw.tasks.set(p.id, { title: 'Fix check failure #1', by: 'CHECK', deps: [], artifacts: {}, summary: '', paths: new Set(), dirtyPaths: new Set(), fix: 1 });
        sw.emit({ type: 'swarm.post', agent: 'CHECK', task: p.id, title: 'Fix check failure #1', deps: [], check: true });
      } else {
        sw.checks.push({ command: 'node check.mjs', by: 'leader', head: sw.sharedHead, ok: true, code: 0, round: 1, output: 'all tests passed', ms: 10, at: Date.now() });
      }
      sw.checking = false;
      sw.schedule();
    };
    sw.verifyGoal = async () => {
      verifyCalls++;
      return { status: 'met', results: [{ criterion: 'Tests pass', verdict: 'met', evidence: 'check passed' }] };
    };
    const hA = sw.handlers(sw.agent('A'));
    sw.launch = (agent, why) => {
      if (why !== 'wake:task' || agent.offer !== fixTaskId) return false;
      agent.state = 'working';
      const tid = agent.offer;
      agent.offer = null;
      const h = sw.handlers(agent);
      const p = (async () => {
        await h.swarm_claim({ task: tid });
        await h.swarm_start({ task: tid });
        await h.swarm_finish({ task: tid, ok: true, summary: 'fixed bug' });
        agent.state = 'idle';
        sw.schedule();
      })();
      sw.turns.add(p);
      p.finally(() => sw.turns.delete(p));
      return true;
    };
    try {
      await hA.swarm_post({ title: 'Feature implementation' }); // t1
      await hA.swarm_post({ title: 'Duplicate feature' }); // t2
      await hA.swarm_claim({ task: 1 });
      await hA.swarm_start({ task: 1 });
      await hA.swarm_finish({ task: 1, ok: true, summary: 'implemented' });
      await hA.swarm_cancel({ task: 2, reason: 'duplicate of t1' });

      // Trigger first check: A becomes idle -> decide() runs check #1 (fails, posts fix task) ->
      // decide() wakes an idle agent for fixTaskId -> finishes it, advancing sharedHead ->
      // decide() runs check #2 (passes) -> endNow('done') -> verifyGoal()
      sw.agent('A').state = 'idle';
      sw.schedule();

      const decided = await sw.ended;
      await sw.end(decided);
      const endEv = events.find((e) => e.type === 'swarm.end');
      check(fixTaskId != null && checkCalls === 2, `check #1 failed & posted fix task t${fixTaskId}, then check #2 passed (checks=${checkCalls})`);
      check(decided === 'done' && verifyCalls === 1,
        `check fail -> fix -> 2nd check pass -> verifyGoal (decided=${decided}, checks=${checkCalls}, verify=${verifyCalls})`);
      check(endEv && endEv.status === 'met' && endEv.tasks.done === 2 && endEv.tasks.failed === 0 && endEv.tasks.left === 0 && endEv.tasks.cancelled === 1,
        'final tally after check-fix cycle is accurate', JSON.stringify(endEv?.tasks));
      check(endEv?.verification?.check?.ok === true && endEv.verification.check.runs === 2 && endEv.verification.check.fixes === 1,
        'final verification records check ok=true, runs=2, fixes=1', JSON.stringify(endEv?.verification?.check));
    } finally {
      close();
    }
  }
}

testPromptsAndMcp();
await testCancelToolBehavior();
await testLifecycleAndPreCancelled();
await testResumePreservesCancelled();
testGmPartyCancelled();
await testAuditRegressions();
await testAuditRound2Regressions();
await testAuditRound3Regressions();
await testAuditRound4Regressions();
await testCapReachedRecovery();

// ── 7. Audit #342 Round 2 regressions (all 5 findings) ──
async function testAuditRound2Regressions() {
  console.log('\n[7] Audit #342 Round 2 regressions (all 5 findings)');

  // 7a. Blocker #1: Parent dir ("src") cancel must NOT undo child file ("src/a.js") held by another task (real GitPlace!)
  {
    const repo = makeTempDir('parent-child-git');
    let gate = null;
    let place = null;
    try {
      execFileSync('git', ['init', '-b', 'main'], { cwd: repo, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repo, stdio: 'ignore' });
      fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
      fs.writeFileSync(path.join(repo, 'src', 'a.js'), 'orig a\n');
      fs.writeFileSync(path.join(repo, 'src', 'b.js'), 'orig b\n');
      execFileSync('git', ['add', '.'], { cwd: repo, stdio: 'ignore' });
      execFileSync('git', ['commit', '-m', 'init'], { cwd: repo, stdio: 'ignore' });

      const iso = await detect(repo);
      place = new GitPlace({ iso, id: `r2${Math.random().toString(16).slice(2, 6)}` });
      await place.setup(['A', 'B']);

      const ctx = await openKernelSwarm({ agents: ['A', 'B'] });
      gate = ctx.gate;
      const { sw } = ctx;
      sw.iso = iso;
      sw.place = place;

      const hA = sw.handlers(sw.agent('A'));
      const hB = sw.handlers(sw.agent('B'));
      await hA.swarm_post({ title: 'Parent dir task' }); // t1
      await hA.swarm_post({ title: 'Wait target' }); // t2
      await hA.swarm_post({ title: 'Child file task' }); // t3

      // B holds t1 with parent directory "src", edits src/a.js and src/b.js, then awaits t2
      await hB.swarm_claim({ task: 1 });
      await hB.swarm_start({ task: 1 });
      await hB.swarm_acquire({ task: 1, paths: ['src'] });
      const wtB = place.rootOf('B');
      fs.writeFileSync(path.join(wtB, 'src', 'a.js'), 'from t1\n');
      fs.writeFileSync(path.join(wtB, 'src', 'b.js'), 'from t1\n');
      await hB.swarm_await({ task: 1, on: 2, kind: 'hard' });

      // B holds t3 with child file "src/a.js" and edits it
      await hB.swarm_claim({ task: 3 });
      await hB.swarm_start({ task: 3 });
      await hB.swarm_acquire({ task: 3, paths: ['src/a.js'] });
      fs.writeFileSync(path.join(wtB, 'src', 'a.js'), 'from t3\n');

      // Leader cancels blocked t1 -> must undo ONLY src/b.js, leaving src/a.js ("from t3") intact!
      const c1 = await hA.swarm_cancel({ task: 1, reason: 'replaced by t3' });
      const contentA = fs.readFileSync(path.join(wtB, 'src', 'a.js'), 'utf8').replace(/\r\n/g, '\n');
      const contentB = fs.readFileSync(path.join(wtB, 'src', 'b.js'), 'utf8').replace(/\r\n/g, '\n');
      check(c1.ok && contentA === 'from t3\n' && contentB === 'orig b\n',
        `real GitPlace: cancelling parent dir task undoes src/b.js but preserves t3's src/a.js (a=${JSON.stringify(contentA)}, b=${JSON.stringify(contentB)})`);
      check(sw.agent('B').lostPaths.has('src/b.js') && !sw.agent('B').lostPaths.has('src/a.js') && !sw.agent('B').lostPaths.has('src'),
        'lostPaths records only src/b.js, not src or src/a.js');
    } finally {
      gate?.close();
      await place?.drop().catch(() => {});
      fs.rmSync(repo, { recursive: true, force: true });
    }
  }

  // 7b. Blocker #2: swarm_finish(ok: true) committingPaths protects files between held.delete and mergeTask completion
  {
    const { sw, undone, close } = await openKernelSwarm();
    let releaseCommit;
    const commitStarted = new Promise((r) => { sw._onCommitStart = r; });
    const commitGate = new Promise((r) => { releaseCommit = r; });
    sw.place.commitTask = async (_id, rels) => {
      sw._onCommitStart();
      await commitGate;
      return { ok: true, files: [...rels], note: `merged ${rels.join(', ')}` };
    };
    try {
      const hA = sw.handlers(sw.agent('A'));
      const hB = sw.handlers(sw.agent('B'));
      await hA.swarm_post({ title: 'Blocked task 1' }); // t1
      await hA.swarm_post({ title: 'Wait target' }); // t2
      await hA.swarm_post({ title: 'Finishing task 3' }); // t3
      await hA.swarm_post({ title: 'Other blocked task 4' }); // t4

      // B acquires src/shared.js + src/t1-only.js on t1 and awaits t2
      await hB.swarm_claim({ task: 1 });
      await hB.swarm_start({ task: 1 });
      await hB.swarm_acquire({ task: 1, paths: ['src/shared.js', 'src/t1-only.js'] });
      sw.place.markDirty('B', 'src/shared.js', 'src/t1-only.js');
      await hB.swarm_await({ task: 1, on: 2, kind: 'hard' });

      // B also had src/shared.js in t4.dirtyPaths (to verify pruneCommittedDirtyPaths after mergeTask!)
      await hB.swarm_claim({ task: 4 });
      await hB.swarm_start({ task: 4 });
      await hB.swarm_acquire({ task: 4, paths: ['src/shared.js'] });
      await hB.swarm_await({ task: 4, on: 2, kind: 'hard' });

      // B acquires src/shared.js on t3 and starts swarm_finish(ok: true) -> held.delete(3) happens, commitTask pauses
      await hB.swarm_claim({ task: 3 });
      await hB.swarm_start({ task: 3 });
      await hB.swarm_acquire({ task: 3, paths: ['src/shared.js'] });
      const finishP = hB.swarm_finish({ task: 3, ok: true, summary: 'done' });
      await commitStarted;

      check(!sw.held.has(3) && sw.committing.get('B')?.has(3), 't3 removed from held but protected in sw.committing during mergeTask');

      // While t3 is in commitTask, leader cancels t1!
      const c1 = await hA.swarm_cancel({ task: 1, reason: 'replaced by t3' });
      const lastUndo = undone[undone.length - 1];
      check(c1.ok && lastUndo && lastUndo.paths.includes('src/t1-only.js') && !lastUndo.paths.includes('src/shared.js'),
        'cancelTask during concurrent swarm_finish protects committing src/shared.js and undoes only src/t1-only.js', JSON.stringify(lastUndo));
      check(!sw.agent('B').lostPaths.has('src/shared.js'), 'committing path is not added to lostPaths');

      releaseCommit();
      const fRes = await finishP;
      check(fRes.ok && !sw.committing.has('B'), 'committing protection cleared after mergeTask completes');
      check(!sw.tasks.get(4).dirtyPaths.has('src/shared.js'), 'pruneCommittedDirtyPaths removes committed path from other tasks of same agent');
    } finally {
      close();
    }
  }

  // 7c. Warn #3: Even if saveRecord('finishing') fails, gate.onRecord is detached before end() cleanup cancel
  //     so cleanup cancellations NEVER leak into kernel.jsonl!
  {
    const repo = makeTempDir('journal-detach');
    let gate = null;
    try {
      execFileSync('git', ['init', '-b', 'main'], { cwd: repo, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repo, stdio: 'ignore' });
      fs.writeFileSync(path.join(repo, 'README.md'), 'hi\n');
      execFileSync('git', ['add', '.'], { cwd: repo, stdio: 'ignore' });
      execFileSync('git', ['commit', '-m', 'init'], { cwd: repo, stdio: 'ignore' });
      const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
      const iso = await detect(repo);
      const stamp = await folderStamp(repo, iso, null);

      const ctx = await openKernelSwarm({ agents: ['A', 'B'] });
      gate = ctx.gate;
      const { sw } = ctx;
      const runId = sw.id;
      const prior = gate.log.splice(0);
      sw.journal = journal(runId, gate, prior);
      // Record a valid 'running' snapshot BEFORE end()
      const hA = sw.handlers(sw.agent('A'));
      await hA.swarm_post({ title: 'Unfinished task' }); // t1
      const savedRunning = {
        id: runId, status: 'interrupted', goal: sw.goal, sessionId: sw.sessionId, turnId: sw.turn.turnId,
        repo: iso.repo, workspace: repo, folderStamp: stamp, sharedSeed: head, sharedHead: head,
        savepoint: null, ready: true, finalizing: false, version: gate.info.version, journal: { ...sw.journal },
        merger: sw.merger, leader: 'A', models: ['mock/mock-agent', 'mock/mock-agent'],
        agents: [{ id: 'A', turn: 1 }, { id: 'B', turn: 0 }], lang: 'en',
        cfg: { agents: 2, timeLimitMin: 0, taskLimit: 20, turnLimit: 0, stepsPerTurn: 0, leaseSec: 180 },
        criteria: [], limits: { timeLimitMin: 0, tasks: 20, turns: 0 }, turns: 1, activeMs: 10, clock: 10, savedAt: Date.now(), limitReason: null,
        tasks: [[1, { title: 'Unfinished task', by: 'A', deps: [], artifacts: {}, summary: '' }]],
      };
      writeSwarmRecord(runId, savedRunning);

      // Simulate saveRecord('finishing') failing!
      sw.saveRecord = () => false;
      const countBeforeEnd = sw.journal.count;
      await sw.end('left');

      check(gate.onRecord === null && sw.journal.count === countBeforeEnd,
        `end() detaches gate.onRecord before cleanup cancel so kernel.jsonl is unchanged (before=${countBeforeEnd}, after=${sw.journal.count})`);

      const inspected = await inspectResume(
        { id: sw.sessionId, workspace: repo, permission: 'full' },
        { id: sw.turn.turnId, kind: 'swarm', outcome: 'interrupted', events: [{ type: 'swarm.start', id: runId }] },
        { resolve: () => ({ ref: 'mock/mock-agent', provider: 'mock', ready: true }) },
      );
      check(inspected.resumable === true && !inspected.tasks?.cancelled,
        'if saveRecord(finishing) failed, replaying kernel.jsonl keeps unfinished task uncancelled', JSON.stringify(inspected));
    } finally {
      gate?.close();
      fs.rmSync(repo, { recursive: true, force: true });
    }
  }

  // 7d. Warn #4: Case-insensitive path normalization (win32) prevents protection bypass
  {
    check(normRel('src\\App.js', { caseInsensitive: true }) === 'src/app.js', 'normRel normalizes slashes and case when caseInsensitive=true');
    check(coveredNorm('src/App.js', ['src/app.js'], { caseInsensitive: true }), 'coveredNorm matches different case file');
    check(coveredNorm('SRC/Sub/File.js', ['src'], { caseInsensitive: true }), 'coveredNorm matches parent dir case-insensitively');
    check(!coveredNorm('src/App.js', ['src/app.js'], { caseInsensitive: false }), 'coveredNorm stays case-sensitive on POSIX');

    if (process.platform === 'win32') {
      const { sw, undone, close } = await openKernelSwarm();
      try {
        const hA = sw.handlers(sw.agent('A'));
        const hB = sw.handlers(sw.agent('B'));
        await hA.swarm_post({ title: 'T1' }); // t1
        await hA.swarm_post({ title: 'Wait' }); // t2
        await hA.swarm_post({ title: 'T3' }); // t3
        await hB.swarm_claim({ task: 1 });
        await hB.swarm_start({ task: 1 });
        await hB.swarm_acquire({ task: 1, paths: ['src/App.js'] });
        sw.place.markDirty('B', 'src/App.js');
        await hB.swarm_await({ task: 1, on: 2, kind: 'hard' });
        await hB.swarm_claim({ task: 3 });
        await hB.swarm_start({ task: 3 });
        await hB.swarm_acquire({ task: 3, paths: ['src/app.js'] });
        const c1 = await hA.swarm_cancel({ task: 1, reason: 'replaced' });
        check(c1.ok && undone.length === 0, 'win32: t3 holding src/app.js protects src/App.js from t1 cancel undo', JSON.stringify(undone));
      } finally {
        close();
      }
    }
  }

  // 7e. Warn #5: GitPlace.undo() throws Error on non-zero git checkout / git rm --cached exit code
  {
    const fakePlace = new GitPlace({ iso: { repo: '/tmp/r', sub: '', baseCommit: '0'.repeat(40), branch: 'main' }, id: 'u1' });
    fakePlace.roots.set('B', { wt: path.resolve('/tmp/wt-fake'), root: path.resolve('/tmp/wt-fake'), branch: 'b' });
    fakePlace.wts = {
      g: async (args) => {
        if (args[0] === 'cat-file') return { code: 0, stdout: '', stderr: '' };
        if (args[0] === 'checkout') return { code: 1, stdout: '', stderr: 'error: unable to unlink old file' };
        return { code: 0, stdout: '', stderr: '' };
      },
    };
    let threwCheckout = '';
    try {
      await fakePlace.undo('B', ['src/fail.js']);
    } catch (err) {
      threwCheckout = err.message;
    }
    check(/git checkout failed/.test(threwCheckout) && /unable to unlink/.test(threwCheckout),
      'GitPlace.undo throws on non-zero git checkout exit', threwCheckout);

    fakePlace.wts = {
      g: async (args) => {
        if (args[0] === 'cat-file') return { code: 128, stdout: '', stderr: 'not found' };
        if (args[0] === 'rm') return { code: 128, stdout: '', stderr: 'fatal: index.lock exists' };
        return { code: 0, stdout: '', stderr: '' };
      },
    };
    let threwRm = '';
    try {
      await fakePlace.undo('B', ['src/new.js']);
    } catch (err) {
      threwRm = err.message;
    }
    check(/git rm --cached failed/.test(threwRm) && /index\.lock/.test(threwRm),
      'GitPlace.undo throws on non-zero git rm --cached exit', threwRm);
  }
}

// ── 8. Audit #342 Round 3 regressions (all 3 findings on revert paths) ──
async function testAuditRound3Regressions() {
  console.log('\n[8] Audit #342 Round 3 regressions (all 3 findings)');

  // 8a. Blocker #1: swarm_acquire parent dir ("src") with lostPaths ("src/a.js") must NOT revert t2's dirty "src/b.js"
  {
    const { sw, close } = await openKernelSwarm();
    const revertedBatches = [];
    const origRevert = sw.place.revert.bind(sw.place);
    sw.place.revert = async (id, gps) => {
      revertedBatches.push({ id, gps: [...gps] });
      return origRevert(id, gps);
    };
    try {
      const hA = sw.handlers(sw.agent('A'));
      const hB = sw.handlers(sw.agent('B'));
      await hA.swarm_post({ title: 'Cancelled task t1' }); // t1
      await hA.swarm_post({ title: 'Awaiting task t2' }); // t2
      await hA.swarm_post({ title: 'Wait target t3' }); // t3
      await hA.swarm_post({ title: 'Parent acquire task t4' }); // t4

      // B holds t1 (src/a.js) -> leader cancels t1 -> B.lostPaths has src/a.js; simulate late write to src/a.js
      await hB.swarm_claim({ task: 1 });
      await hB.swarm_start({ task: 1 });
      await hB.swarm_acquire({ task: 1, paths: ['src/a.js'] });
      sw.place.markDirty('B', 'src/a.js');
      await hA.swarm_cancel({ task: 1, reason: 'obsolete' });
      sw.place.markDirty('B', 'src/a.js'); // late write after cancel

      // B holds t2 (src/b.js), edits src/b.js, and awaits t3
      await hB.swarm_claim({ task: 2 });
      await hB.swarm_start({ task: 2 });
      await hB.swarm_acquire({ task: 2, paths: ['src/b.js'] });
      sw.place.markDirty('B', 'src/b.js');
      await hB.swarm_await({ task: 2, on: 3, kind: 'hard' });

      // B acquires parent dir "src" on t4 -> must revert ONLY src/a.js, preserving t2's src/b.js!
      await hB.swarm_claim({ task: 4 });
      await hB.swarm_start({ task: 4 });
      const acq = await hB.swarm_acquire({ task: 4, paths: ['src'] });
      const dirtyAfter = await sw.place.changed('B');
      check(acq.ok && revertedBatches.length === 1 && revertedBatches[0].gps.join(',') === 'src/a.js',
        `swarm_acquire(src) reverts only lost src/a.js, never t2's src/b.js (${JSON.stringify(revertedBatches)})`);
      check(dirtyAfter.includes('src/b.js') && !dirtyAfter.includes('src/a.js'),
        `t2's dirty src/b.js stays intact while src/a.js is reverted (${JSON.stringify(dirtyAfter)})`);
      check(!sw.agent('B').lostPaths.has('src/a.js'), 'resolved lostPath src/a.js cleared after revert succeeds');
    } finally {
      close();
    }
  }

  // 8b. Blocker #2: swarm_revert({ paths: ['src'] }) rejects when child path is held, committing, or awaiting-dirty
  {
    const { sw, close } = await openKernelSwarm();
    const reverted = [];
    let releaseCommit;
    const commitStarted = new Promise((r) => { sw._onCommitStart = r; });
    const commitGate = new Promise((r) => { releaseCommit = r; });
    const origRevert = sw.place.revert.bind(sw.place);
    sw.place.revert = async (id, gps) => {
      reverted.push([...gps]);
      return origRevert(id, gps);
    };
    sw.place.commitTask = async (_id, rels) => {
      sw._onCommitStart();
      await commitGate;
      return { ok: true, files: [...rels], note: 'merged' };
    };
    try {
      const hA = sw.handlers(sw.agent('A'));
      const hB = sw.handlers(sw.agent('B'));
      await hA.swarm_post({ title: 'Child held task' }); // t1
      await hA.swarm_post({ title: 'Wait target' }); // t2
      await hA.swarm_post({ title: 'Awaiting dirty task' }); // t3

      // Case 1: B holds child src/a.js -> swarm_revert(['src']) refused!
      await hB.swarm_claim({ task: 1 });
      await hB.swarm_start({ task: 1 });
      await hB.swarm_acquire({ task: 1, paths: ['src/a.js'] });
      sw.place.markDirty('B', 'src/a.js', 'tmp/stray.txt');
      const revHeld = await hB.swarm_revert({ paths: ['src'] });
      check(!revHeld.ok && revHeld.summary === 'held' && reverted.length === 0,
        'swarm_revert(src) refused when child src/a.js is held by t1');

      // Case 2: t1 finishing (removed from held, currently committing) -> swarm_revert(['src']) STILL refused!
      const finP = hB.swarm_finish({ task: 1, ok: true, summary: 'done' });
      await commitStarted;
      const revCommitting = await hB.swarm_revert({ paths: ['src'] });
      check(!revCommitting.ok && revCommitting.summary === 'held' && reverted.length === 0,
        'swarm_revert(src) refused when child src/a.js is committing in mergeTask');
      releaseCommit();
      await finP;

      // Case 3: t3 awaiting with dirty src/c.js -> swarm_revert(['src']) refused!
      await hB.swarm_claim({ task: 3 });
      await hB.swarm_start({ task: 3 });
      await hB.swarm_acquire({ task: 3, paths: ['src/c.js'] });
      sw.place.markDirty('B', 'src/c.js');
      await hB.swarm_await({ task: 3, on: 2, kind: 'hard' });
      const revAwaiting = await hB.swarm_revert({ paths: ['src'] });
      check(!revAwaiting.ok && revAwaiting.summary === 'held' && reverted.length === 0,
        'swarm_revert(src) refused when child src/c.js is dirty in awaiting task t3');

      // Case 4: Unrelated stray tmp/stray.txt -> succeeds!
      const revStray = await hB.swarm_revert({ paths: ['tmp'] });
      check(revStray.ok && reverted.length === 1 && reverted[0].join(',') === 'tmp/stray.txt',
        `swarm_revert(tmp) reverts only concrete stray file tmp/stray.txt (${JSON.stringify(reverted)})`);
    } finally {
      close();
    }
  }

  // 8c. Warn #3: GitPlace.revert() throws on non-zero git exit; swarm_acquire & swarm_revert preserve lostPaths/strays on failure
  {
    const fakePlace = new GitPlace({ iso: { repo: '/tmp/r', sub: '', baseCommit: '0'.repeat(40), branch: 'main' }, id: 'r3' });
    fakePlace.roots.set('B', { wt: path.resolve('/tmp/wt-r3'), root: path.resolve('/tmp/wt-r3'), branch: 'b' });
    fakePlace.wts = {
      g: async (args) => {
        if (args[0] === 'cat-file') return { code: 0, stdout: '', stderr: '' };
        if (args[0] === 'checkout') return { code: 1, stdout: '', stderr: 'error: permission denied' };
        return { code: 0, stdout: '', stderr: '' };
      },
    };
    let errCo = '';
    try { await fakePlace.revert('B', ['src/a.js']); } catch (e) { errCo = e.message; }
    check(/git checkout failed/.test(errCo) && /permission denied/.test(errCo),
      'GitPlace.revert throws on non-zero git checkout exit', errCo);

    fakePlace.wts = {
      g: async (args) => {
        if (args[0] === 'cat-file') return { code: 128, stdout: '', stderr: 'missing' };
        if (args[0] === 'rm') return { code: 128, stdout: '', stderr: 'fatal: index locked' };
        return { code: 0, stdout: '', stderr: '' };
      },
    };
    let errRm = '';
    try { await fakePlace.revert('B', ['src/new.js']); } catch (e) { errRm = e.message; }
    check(/git rm --cached failed/.test(errRm) && /index locked/.test(errRm),
      'GitPlace.revert throws on non-zero git rm --cached exit', errRm);

    // On place.revert failure inside swarm_acquire, agent.lostPaths is preserved; inside swarm_revert, strays preserved
    const { sw, close } = await openKernelSwarm();
    sw.place.revert = async () => { throw new Error('git checkout failed: locked'); };
    try {
      const hA = sw.handlers(sw.agent('A'));
      const hB = sw.handlers(sw.agent('B'));
      await hA.swarm_post({ title: 'Reacquire task' }); // t1
      sw.agent('B').lostPaths.add('src/lost.js');
      sw.agent('B').strays.add('tmp/bad.txt');
      sw.place.markDirty('B', 'src/lost.js', 'tmp/bad.txt');

      await hB.swarm_claim({ task: 1 });
      await hB.swarm_start({ task: 1 });
      const acq = await hB.swarm_acquire({ task: 1, paths: ['src/lost.js'] });
      check(acq.ok && /could not revert leftover changes/.test(acq.output) && sw.agent('B').lostPaths.has('src/lost.js'),
        'swarm_acquire preserves lostPaths and warns when place.revert fails');

      const rev = await hB.swarm_revert({ paths: ['tmp/bad.txt'] });
      check(!rev.ok && rev.summary === 'revert failed' && sw.agent('B').strays.has('tmp/bad.txt'),
        'swarm_revert returns error and preserves agent.strays when place.revert fails');
    } finally {
      close();
    }
  }
}

// ── 9. Audit #342 Round 4 regressions (all 3 items) ──
async function testAuditRound4Regressions() {
  console.log('\n[9] Audit #342 Round 4 regressions (all 3 items)');

  // 9a. Item 1 (BLOCKER): resolveUndoPaths protects other task's awaiting dirtyPaths; actual write transfers ownership
  {
    const { sw, undone, close } = await openKernelSwarm();
    try {
      const hA = sw.handlers(sw.agent('A'));
      const hB = sw.handlers(sw.agent('B'));
      await hA.swarm_post({ title: 'Awaiting task t1' }); // t1
      await hA.swarm_post({ title: 'Wait target t2' }); // t2
      await hA.swarm_post({ title: 'Parent dir task t3 (untouched a.js)' }); // t3
      await hA.swarm_post({ title: 'Parent dir task t4 (overwrites a.js)' }); // t4
      await hA.swarm_post({ title: 'Failing parent task t5' }); // t5

      // B holds t1 (src/a.js), writes src/a.js via withCoveredPath, and awaits t2
      await hB.swarm_claim({ task: 1 });
      await hB.swarm_start({ task: 1 });
      await hB.swarm_acquire({ task: 1, paths: ['src/a.js'] });
      await sw.withCoveredPath(sw.agent('B'), 'src/a.js', () => { sw.place.markDirty('B', 'src/a.js'); });
      await hB.swarm_await({ task: 1, on: 2, kind: 'hard' });
      check(sw.tasks.get(1).dirtyPaths.has('src/a.js'), 't1 keeps src/a.js in dirtyPaths after swarm_await');

      // Subcase A: t3 acquires parent dir "src", writes ONLY src/b.js -> cancelling t3 protects t1's src/a.js!
      await hB.swarm_claim({ task: 3 });
      await hB.swarm_start({ task: 3 });
      await hB.swarm_acquire({ task: 3, paths: ['src'] });
      await sw.withCoveredPath(sw.agent('B'), 'src/b.js', () => { sw.place.markDirty('B', 'src/b.js'); });
      const c3 = await hA.swarm_cancel({ task: 3, reason: 'obsolete' });
      const u3 = undone[undone.length - 1];
      const dirtyAfter3 = await sw.place.changed('B');
      check(c3.ok && u3 && u3.paths.join(',') === 'src/b.js' && dirtyAfter3.includes('src/a.js'),
        `cancelling parent-dir t3 undoes only src/b.js and protects t1's awaiting src/a.js (undo=${JSON.stringify(u3)}, dirty=${JSON.stringify(dirtyAfter3)})`);

      // Subcase C: t5 acquires parent dir "src", writes src/c.js, and fails (swarm_finish ok=false) -> protects t1's src/a.js!
      await hB.swarm_claim({ task: 5 });
      await hB.swarm_start({ task: 5 });
      await hB.swarm_acquire({ task: 5, paths: ['src'] });
      await sw.withCoveredPath(sw.agent('B'), 'src/c.js', () => { sw.place.markDirty('B', 'src/c.js'); });
      const f5 = await hB.swarm_finish({ task: 5, ok: false, summary: 'failed' });
      const u5 = undone[undone.length - 1];
      const dirtyAfter5 = await sw.place.changed('B');
      check(f5.ok && u5 && u5.paths.join(',') === 'src/c.js' && dirtyAfter5.includes('src/a.js'),
        `failing parent-dir t5 undoes only src/c.js and protects t1's awaiting src/a.js (undo=${JSON.stringify(u5)}, dirty=${JSON.stringify(dirtyAfter5)})`);

      // Subcase B: t4 acquires parent dir "src" AND actually overwrites src/a.js via withCoveredPath ->
      // ownership transfers from t1 to t4, so cancelling t4 DOES undo src/a.js!
      await hB.swarm_claim({ task: 4 });
      await hB.swarm_start({ task: 4 });
      await hB.swarm_acquire({ task: 4, paths: ['src'] });
      await sw.withCoveredPath(sw.agent('B'), 'src/a.js', () => { sw.place.markDirty('B', 'src/a.js'); });
      check(!sw.tasks.get(1).dirtyPaths.has('src/a.js') && sw.tasks.get(4).dirtyPaths.has('src/a.js'),
        'withCoveredPath write transfers src/a.js dirty ownership from awaiting t1 to writing t4');
      const c4 = await hA.swarm_cancel({ task: 4, reason: 'replaced' });
      const u4 = undone[undone.length - 1];
      check(c4.ok && u4 && u4.paths.includes('src/a.js'),
        `cancelling t4 undoes src/a.js after t4 actually overwrote it (undo=${JSON.stringify(u4)})`);
    } finally {
      close();
    }
  }

  // 9b. Item 2 (WARN): release.js giveBack catches undo() exception and completes metadata, events, and holder note
  {
    const { sw, events, close } = await openKernelSwarm();
    sw.place.undo = async () => { throw new Error('EBUSY: file locked'); };
    try {
      const hA = sw.handlers(sw.agent('A'));
      const hB = sw.handlers(sw.agent('B'));
      await hA.swarm_post({ title: 'Release undo fail task' }); // t1
      await hB.swarm_claim({ task: 1 });
      await hB.swarm_start({ task: 1 });
      await hB.swarm_acquire({ task: 1, paths: ['src/rel.js'] });
      sw.place.markDirty('B', 'src/rel.js');

      const rel = await hA.swarm_release({ task: 1, reason: 'wrong approach' });
      const meta = sw.tasks.get(1);
      const stEv = events.find((e) => e.type === 'swarm.status' && e.task === 1 && e.status === 'todo' && e.why === 'released');
      const lockOff = events.find((e) => e.type === 'swarm.lock' && e.task === 1 && e.agent === 'B' && e.on === false);
      const bNotes = sw.agent('B').pending((n) => n.kind === 'lost');

      check(rel.ok && /EBUSY: file locked/.test(rel.output), 'releaseTask catches undo() error and reports warning in output');
      check(meta.paths.size === 0 && meta.dirtyPaths.size === 0 && meta.released?.reason === 'wrong approach',
        'releaseTask clears paths/dirtyPaths and records meta.released despite undo() error');
      check(!!stEv && !!lockOff && sw.agent('B').lostPaths.has('src/rel.js') && bNotes.length === 1 && /EBUSY: file locked/.test(bNotes[0].text),
        'releaseTask emits status/lock, records lostPaths, and delivers lost note despite undo() error');
      check(sw.errors.some((e) => /undo t1 failed/.test(e.message)), 'releaseTask records undo error in sw.errors');
    } finally {
      close();
    }
  }

  // 9c. Item 3: committing paths protected in heldGitPaths/checkStrays; _syncAgent reverts incoming awaiting file and prunes dirtyPaths
  {
    const { sw, close } = await openKernelSwarm();
    let incomingFiles = [];
    sw.place.incoming = async () => incomingFiles;
    try {
      const hA = sw.handlers(sw.agent('A'));
      const hB = sw.handlers(sw.agent('B'));
      await hA.swarm_post({ title: 'Awaiting shared file task' }); // t1
      await hA.swarm_post({ title: 'Wait target' }); // t2
      await hA.swarm_post({ title: 'Committing task' }); // t3

      // B edits shared.txt and awaits t2 -> t1.dirtyPaths has shared.txt
      await hB.swarm_claim({ task: 1 });
      await hB.swarm_start({ task: 1 });
      await hB.swarm_acquire({ task: 1, paths: ['shared.txt'] });
      await sw.withCoveredPath(sw.agent('B'), 'shared.txt', () => { sw.place.markDirty('B', 'shared.txt'); });
      await hB.swarm_await({ task: 1, on: 2, kind: 'hard' });

      // Simulate t3 committing committing.txt, plus an unrelated stray.txt
      sw.trackCommitting('B', 3, ['committing.txt']);
      sw.place.markDirty('B', 'committing.txt', 'stray.txt');

      // heldGitPaths includes committing.txt (not shared.txt unless includeAwaitingDirty=true)
      const heldSync = sw.heldGitPaths(sw.agent('B'));
      check(heldSync.has('committing.txt') && !heldSync.has('shared.txt'),
        'heldGitPaths protects committing paths without blocking incoming sync of awaiting paths');

      // checkStrays skips committing.txt AND awaiting shared.txt, flagging only stray.txt
      const strayMsg = await sw.checkStrays(sw.agent('B'));
      check(strayMsg.includes('stray.txt') && !strayMsg.includes('committing.txt') && !strayMsg.includes('shared.txt'),
        `checkStrays ignores committing and awaiting dirtyPaths, flagging only stray.txt (${strayMsg})`);

      // _syncAgent: when shared branch brings incoming shared.txt, reverts shared.txt (official swarm_await spec!)
      // and prunes shared.txt from t1.dirtyPaths!
      sw.untrackCommitting('B', 3);
      incomingFiles = ['shared.txt'];
      const syncNote = await sw.syncAgent(sw.agent('B'));
      const dirtyAfterSync = await sw.place.changed('B');
      check(syncNote.includes('shared.txt') && !dirtyAfterSync.includes('shared.txt'),
        '_syncAgent reverts incoming awaiting file per swarm_await spec');
      check(!sw.tasks.get(1).dirtyPaths.has('shared.txt'),
        '_syncAgent prunes reverted incoming file from awaiting task dirtyPaths');
    } finally {
      close();
    }
  }
}

// ── 10. Claim limit exhaustion (capReached / #345) ──
async function testCapReachedRecovery() {
  console.log('\n[10] Claim limit exhaustion (capReached / #345)');

  // 10a. Exhausted todo task (3/3) + dependent task: not offered, board flags it,
  //      claim returns leader/worker guidance, leader woken once with remind note naming tDep and t1,
  //      post/await reject hard/artifact deps on it, and post allows title reuse for cancelled/exhausted tasks.
  {
    const { sw, close } = await openKernelSwarm();
    const origSchedule = sw.schedule.bind(sw);
    sw.schedule = () => {};
    const launches = [];
    sw.launch = (agent, why) => {
      launches.push({
        agent: agent.id,
        why,
        notes: agent.pending((n) => n.kind === 'remind').map((n) => n.text),
      });
      return true;
    };
    try {
      const hA = sw.handlers(sw.agent('A'));
      const hB = sw.handlers(sw.agent('B'));
      const hC = sw.handlers(sw.agent('C'));

      await hA.swarm_post({ title: 'Core build task' }); // t1
      await hA.swarm_post({ title: 'Follow-up test task', deps: [{ task: 1, kind: 'hard' }] }); // t2
      await hA.swarm_post({ title: 'Already cancelled task' }); // t3
      await hA.swarm_post({ title: 'Running work for await' }); // t4
      await hA.swarm_cancel({ task: 3, reason: 'obsolete' });

      // Exhaust t1's 3-attempt claim cap via B (2 attempts) + C (1 attempt)
      await hB.swarm_claim({ task: 1 });
      await hB.swarm_release({ task: 1, reason: 'try 1' });
      await hB.swarm_claim({ task: 1 });
      await hB.swarm_release({ task: 1, reason: 'try 2' });
      await hC.swarm_claim({ task: 1 });
      await hC.swarm_release({ task: 1, reason: 'try 3' });

      // Keep t4 held by C so only t1 (exhausted) and t2 (waiting on t1) exist as unheld tasks
      await hC.swarm_claim({ task: 4 });
      await hC.swarm_start({ task: 4 });
      sw.agent('A').state = 'idle';
      sw.agent('B').state = 'idle';
      sw.agent('C').state = 'working';
      sw.schedule = origSchedule;

      // Board exposes attempts, cap, and claim_exhausted: true
      const boardA = await sw.board(sw.agent('A'));
      const bt1 = boardA.tasks.find((t) => t.id === 1);
      const bt4 = boardA.tasks.find((t) => t.id === 4);
      check(bt1 && bt1.status === 'todo' && bt1.attempts === 3 && bt1.cap === 3 && bt1.claim_exhausted === true,
        'swarm_board exposes attempts:3, cap:3, claim_exhausted:true on exhausted todo task', JSON.stringify(bt1));
      check(bt4 && bt4.attempts === 1 && bt4.cap === 3 && !('claim_exhausted' in bt4),
        'swarm_board omits claim_exhausted on non-exhausted task', JSON.stringify(bt4));

      // decide() wakes Leader A once with remind note naming t2 and t1, and never offers t1 to B
      await sw.decide();
      const firstLaunches = [...launches];
      const leadWake = firstLaunches.find((x) => x.agent === 'A' && x.why === 'wake:remind');
      const workerOffer = firstLaunches.find((x) => x.why === 'wake:task');
      check(!workerOffer, 'decide() does not offer claim-exhausted task to idle worker B', JSON.stringify(firstLaunches));
      check(!!leadWake && leadWake.notes.some((n) => n.includes('Task 1 "Core build task"') && n.includes('3/3, capReached') && n.includes('t2') && n.includes('swarm_cancel') && n.includes('swarm_post')),
        'decide() wakes Leader A with remind note naming dependent t2 and t1', JSON.stringify(leadWake));

      // Consume A's note and run decide() again: leader must NOT be notified twice for t1
      sw.agent('A').takeNotes('wake');
      launches.length = 0;
      await sw.decide();
      check(!launches.some((x) => x.agent === 'A' && x.why === 'wake:remind') && !launches.some((x) => x.why === 'wake:task'),
        'decide() notifies Leader A only once per claim-exhausted task', JSON.stringify(launches));

      // swarm_claim returns distinct worker vs leader capReached guidance (even if A has stale sw.lost entry)
      sw.agent('A').state = 'working';
      const claimB = await hB.swarm_claim({ task: 1 });
      check(!claimB.ok && claimB.summary === 'refused: capReached' && /Do not retry swarm_claim/.test(claimB.output) && /ask the leader \(A\)/.test(claimB.output) && /swarm_say/.test(claimB.output),
        'worker swarm_claim on exhausted task gives capReached ask-leader guidance', claimB.output);

      sw.lost.set('A:1', 1);
      const claimA = await hA.swarm_claim({ task: 1 });
      sw.lost.delete('A:1');
      check(!claimA.ok && claimA.summary === 'refused: capReached' && /Cancel any active dependent tasks first with swarm_cancel/.test(claimA.output) && /swarm_post/.test(claimA.output),
        'leader swarm_claim on exhausted task gives capReached cancel-and-replace guidance even with stale sw.lost', claimA.output);

      // swarm_post & swarm_await reject hard/artifact deps on capExhausted task
      const postHard = await hA.swarm_post({ title: 'Hard dep on exhausted', deps: [{ task: 1, kind: 'hard' }] });
      const postArt = await hA.swarm_post({ title: 'Art dep on exhausted', deps: [{ task: 1, kind: 'artifact', name: 'spec' }] });
      const postSoft = await hA.swarm_post({ title: 'Soft dep on exhausted', deps: [{ task: 1, kind: 'soft' }] });
      check(!postHard.ok && postHard.summary === 'exhausted dependency' && /swarm_cancel/.test(postHard.output),
        'swarm_post refuses hard dependency on claim-exhausted task', JSON.stringify(postHard));
      check(!postArt.ok && postArt.summary === 'exhausted dependency',
        'swarm_post refuses artifact dependency on claim-exhausted task', JSON.stringify(postArt));
      check(postSoft.ok, 'swarm_post allows soft dependency on claim-exhausted task', JSON.stringify(postSoft));

      const awaitHard = await hC.swarm_await({ task: 4, on: 1, kind: 'hard' });
      const awaitArt = await hC.swarm_await({ task: 4, on: 1, kind: 'artifact', name: 'spec' });
      check(!awaitHard.ok && awaitHard.summary === 'exhausted dependency',
        'swarm_await refuses hard dependency on claim-exhausted task', JSON.stringify(awaitHard));
      check(!awaitArt.ok && awaitArt.summary === 'exhausted dependency',
        'swarm_await refuses artifact dependency on claim-exhausted task', JSON.stringify(awaitArt));

      // Title reuse: allowed for cancelled (t3) and capExhausted (t1), still refused for active (t2)
      const reuseCancelled = await hA.swarm_post({ title: 'Already cancelled task' });
      const reuseExhausted = await hA.swarm_post({ title: 'Core build task' });
      const dupActive = await hA.swarm_post({ title: 'Follow-up test task' });
      check(reuseCancelled.ok, 'swarm_post allows reusing title of cancelled task', JSON.stringify(reuseCancelled));
      check(reuseExhausted.ok, 'swarm_post allows reusing title of claim-exhausted task', JSON.stringify(reuseExhausted));
      check(!dupActive.ok && dupActive.summary === 'same as t2', 'swarm_post still blocks reusing title of active task', JSON.stringify(dupActive));
    } finally {
      close();
    }
  }

  // 10b. Final-attempt (3/3) running task with expired lease auto-reclaims to todo (capExhausted),
  //      undoes uncommitted work, and wakes Leader A instead of waking a worker into capReached.
  {
    const { sw, undone, close } = await openKernelSwarm();
    const origSchedule = sw.schedule.bind(sw);
    sw.schedule = () => {};
    const launches = [];
    sw.launch = (agent, why) => {
      launches.push({
        agent: agent.id,
        why,
        notes: agent.pending((n) => n.kind === 'remind').map((n) => n.text),
      });
      return true;
    };
    try {
      const hA = sw.handlers(sw.agent('A'));
      const hB = sw.handlers(sw.agent('B'));
      await hA.swarm_post({ title: 'Flaky final attempt task' }); // t1
      await hB.swarm_claim({ task: 1 });
      await hB.swarm_release({ task: 1, reason: 'try 1' });
      await hB.swarm_claim({ task: 1 });
      await hB.swarm_release({ task: 1, reason: 'try 2' });
      await hB.swarm_claim({ task: 1 });
      await hB.swarm_start({ task: 1 });
      await hB.swarm_acquire({ task: 1, paths: ['src/expired.js'] });
      await sw.withCoveredPath(sw.agent('B'), 'src/expired.js', () => { sw.place.markDirty('B', 'src/expired.js'); });

      // Lease expires while B is idle; A and C are also idle
      sw.clockBase += sw.lease + 1000;
      sw.agent('A').state = 'idle';
      sw.agent('B').state = 'idle';
      sw.agent('C').state = 'idle';
      sw.schedule = origSchedule;

      await sw.decide();
      const board = await sw.board(sw.agent('A'));
      const bt1 = board.tasks.find((t) => t.id === 1);
      check(bt1 && bt1.status === 'todo' && bt1.holder === null && bt1.attempts === 3 && bt1.cap === 3 && bt1.claim_exhausted === true,
        'decide() auto-reclaims expired 3/3 running task to claim-exhausted todo', JSON.stringify(bt1));
      check(undone.some((u) => u.holderId === 'B' && u.paths.includes('src/expired.js')),
        'auto-reclaim undoes uncommitted changes of expired 3/3 task', JSON.stringify(undone));
      check(!launches.some((x) => x.why === 'wake:task'),
        'decide() does not wake any worker into capReached after auto-reclaim', JSON.stringify(launches));
      const leadWake = launches.find((x) => x.agent === 'A' && x.why === 'wake:remind');
      check(!!leadWake && leadWake.notes.some((n) => n.includes('Cancel task 1 with swarm_cancel')),
        'decide() wakes Leader A with remind note after auto-reclaim', JSON.stringify(leadWake));
    } finally {
      close();
    }
  }

  // 10c. End-to-end recovery: exhausted t1 + dependent t2 -> Leader cancels t2, cancels t1,
  //      posts replacements with original titles -> worker finishes both -> Swarm ends 'done'.
  {
    const { sw, events, close } = await openKernelSwarm();
    sw.verifyGoal = async () => ({ status: 'unchecked', reason: 'no-checklist', results: [] });
    try {
      const hA = sw.handlers(sw.agent('A'));
      const hB = sw.handlers(sw.agent('B'));
      await hA.swarm_post({ title: 'Build API' }); // t1
      await hA.swarm_post({ title: 'Verify API', deps: [{ task: 1, kind: 'hard' }] }); // t2

      for (let i = 0; i < 3; i++) {
        await hB.swarm_claim({ task: 1 });
        await hB.swarm_release({ task: 1, reason: `attempt ${i + 1}` });
      }

      // Leader follows the remind guidance: cancel t2 first, then cancel t1, then post replacements with same titles
      const c2 = await hA.swarm_cancel({ task: 2, reason: 'depends on exhausted t1' });
      const c1 = await hA.swarm_cancel({ task: 1, reason: 'reached claim limit 3/3' });
      const p1 = await hA.swarm_post({ title: 'Build API' });
      const newT1 = Number(p1.output.match(/Posted task (\d+)/)?.[1]);
      const p2 = await hA.swarm_post({ title: 'Verify API', deps: [{ task: newT1, kind: 'hard' }] });
      const newT2 = Number(p2.output.match(/Posted task (\d+)/)?.[1]);
      check(c2.ok && c1.ok && p1.ok && p2.ok && newT1 > 2 && newT2 > newT1,
        'leader cancels dependent + exhausted tasks and posts replacements with original titles', JSON.stringify({ c2, c1, p1, p2 }));

      // Worker finishes replacement tasks
      await hB.swarm_claim({ task: newT1 });
      await hB.swarm_start({ task: newT1 });
      await hB.swarm_finish({ task: newT1, ok: true, summary: 'api built' });
      await hB.swarm_claim({ task: newT2 });
      await hB.swarm_start({ task: newT2 });
      await hB.swarm_finish({ task: newT2, ok: true, summary: 'api verified' });

      sw.agent('A').state = 'idle';
      sw.agent('B').state = 'idle';
      sw.agent('C').state = 'idle';
      sw.schedule();
      const decided = await sw.ended;
      await sw.end(decided);
      const endEv = events.find((e) => e.type === 'swarm.end');
      check(decided === 'done' && endEv?.status === 'done',
        `end-to-end recovery ends with status "done" (decided=${decided}, end=${endEv?.status})`);
      check(endEv && endEv.tasks.done === 2 && endEv.tasks.failed === 0 && endEv.tasks.left === 0 && endEv.tasks.cancelled === 2,
        'end-to-end recovery tally counts done=2, failed=0, left=0, cancelled=2', JSON.stringify(endEv?.tasks));
    } finally {
      close();
    }
  }

  // 10d. Final-attempt (3/3) running task held by Leader A itself with expired lease also auto-reclaims cleanly.
  {
    const { sw, close } = await openKernelSwarm();
    const origSchedule = sw.schedule.bind(sw);
    sw.schedule = () => {};
    const launches = [];
    sw.launch = (agent, why) => {
      launches.push({
        agent: agent.id,
        why,
        notes: agent.pending((n) => n.kind === 'remind').map((n) => n.text),
      });
      return true;
    };
    try {
      const hA = sw.handlers(sw.agent('A'));
      await hA.swarm_post({ title: 'Leader final attempt task' }); // t1
      await hA.swarm_claim({ task: 1 });
      await hA.swarm_release({ task: 1, reason: 'try 1' });
      await hA.swarm_claim({ task: 1 });
      await hA.swarm_release({ task: 1, reason: 'try 2' });
      await hA.swarm_claim({ task: 1 });
      await hA.swarm_start({ task: 1 });

      sw.clockBase += sw.lease + 1000;
      sw.agent('A').state = 'idle';
      sw.agent('B').state = 'idle';
      sw.agent('C').state = 'idle';
      sw.schedule = origSchedule;

      await sw.decide();
      const board = await sw.board(sw.agent('A'));
      const bt1 = board.tasks.find((t) => t.id === 1);
      check(bt1 && bt1.status === 'todo' && bt1.holder === null && bt1.claim_exhausted === true,
        'decide() auto-reclaims expired 3/3 task held by Leader A itself', JSON.stringify(bt1));
      check(!launches.some((x) => x.why === 'wake:task') && launches.some((x) => x.agent === 'A' && x.notes.some((n) => n.includes('3/3, capReached') && n.includes('Cancel task 1 with swarm_cancel'))),
        'leader receives remind note and no worker is offered task after self-held auto-reclaim', JSON.stringify(launches));
    } finally {
      close();
    }
  }
}

console.log(`\nSummary: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
