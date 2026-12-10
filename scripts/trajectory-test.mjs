// Automated tests for Crunch Code — Agent Trace Recorder (Sections 12 & Provider Policy Update).
// Verifies all masking/storage/parallel/crash tests PLUS all 10 Provider Policy, Dual-Mode Export,
// Provenance Contamination, Mandatory Audit Gate, API Direct Call, and Legacy 1.0.0 Compatibility requirements.
// Uses only temporary folders inside CRUNCH_SCRATCH (or an isolated temp dir); never calls real models/APIs.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { TrajectoryMasker, isSensitiveFilePath, auditTrajectory, remaskTrajectoryPaths, MAX_MASK_DEPTH, REDACTED_MAX_DEPTH } from '../server/trajectory/masker.js';
import { normalizeTrajectory, SCHEMA_VERSION } from '../server/trajectory/normalizer.js';
import { TrajectoryStorage, atomicWriteFileSync } from '../server/trajectory/storage.js';
import { TrajectoryCollector, MAX_EVENTS_PER_TURN } from '../server/trajectory/collector.js';
import {
  reviewExport,
  exportJsonl,
  validateExportLine,
  TRAINING_EXPORT_FORMATS,
} from '../server/trajectory/exporter.js';
import {
  evaluateProviderPolicy,
  evaluateTrajectoryPolicy,
  OVERRIDES_FILENAME,
  POLICY_VERSION,
} from '../server/trajectory/policy.js';
import { createTrajectoryService } from '../server/trajectory/index.js';
import { trajectoryRoute } from '../server/routes/trajectory.js';
import { NEXT } from '../server/routes/next.js';

const baseTmp = process.env.CRUNCH_SCRATCH
  ? path.join(process.env.CRUNCH_SCRATCH, `traj-test-${Date.now().toString(36)}`)
  : fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-traj-test-'));
fs.mkdirSync(baseTmp, { recursive: true });

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`ok   ${name}`);
  } catch (err) {
    failed++;
    console.error(`FAIL ${name}\n  ${err && err.stack ? err.stack : err}`);
  }
}

function makeTempDataDir(label) {
  const dir = path.join(baseTmp, `${label}-${Math.random().toString(36).slice(2, 8)}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function writeOverrides(dataDir, overrides) {
  fs.writeFileSync(
    path.join(dataDir, OVERRIDES_FILENAME),
    JSON.stringify({ version: 1, overrides }, null, 2),
    'utf8',
  );
}

function makeValidAgreement(ref = 'AGR-2026-001') {
  return {
    agreement_ref: ref,
    effective_date: '2026-04-01',
    granted_by: 'AI Governance Committee',
    scope: 'internal_sft',
  };
}

// Synthetic secrets constructed dynamically so repo secret-scan stays clean
const FAKE_ANTHROPIC = `sk-ant-${'A1b2C3d4E5f6G7h8I9j0K1l2M3n4'}`;
const FAKE_OPENAI = `sk-proj-${'Z9y8X7w6V5u4T3s2R1q0P9o8N7m6'}`;
const FAKE_GH = `ghp_${'1234567890abcdef1234567890abcdef1234'}`;
const FAKE_EMAIL = `alice.dev@${'private-corp.org'}`;
const FAKE_PEM = [
  '-----BEGIN ' + 'OPENSSH PRIVATE KEY-----',
  'b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZW',
  '-----END ' + 'OPENSSH PRIVATE KEY-----',
].join('\n');

// ── Test 1: OFF mode generates zero files/data ──────────────────────────
await test('1. OFF mode generates zero files and zero collected data', async () => {
  const dataDir = makeTempDataDir('off');
  const storage = new TrajectoryStorage({ dataDir });
  const collector = new TrajectoryCollector({ storage, dataDirs: [dataDir] });

  assert.equal(storage.config.enabled, false, 'enabled must default to false');
  assert.equal(storage.config.trainingExportEnabled, false, 'trainingExportEnabled must default to false');
  const id = collector.captureCompletedTurn({
    sessionId: 'sess-off',
    workspace: 'C:\\Users\\alice\\work\\app',
    model: { provider: 'mock', model: 'mock-agent' },
    inputMessages: [{ role: 'user', content: 'Fix bug' }],
    events: [
      { type: 'text.delta', text: 'Done.' },
      { type: 'turn.end' },
    ],
  });
  await collector.flush();

  assert.equal(id, null, 'capture should return null when OFF');
  assert.equal(fs.existsSync(storage.storageDir), false, 'trajectories directory must not be created when OFF');
  assert.equal(fs.readdirSync(dataDir).length, 0, 'zero files created inside dataDir when OFF');
});

// ── Test 2: Pre-mask secrets never written + fail-closed drop works ─────
await test('2. Pre-mask secrets are masked, sensitive files excluded, and fail-closed drops leaks', async () => {
  const dataDir = makeTempDataDir('secrets');
  const storage = new TrajectoryStorage({ dataDir });
  storage.updateConfig({ enabled: true, pathMaskMode: 'randomized' });
  const runtimeSecret = 'SUPER_SECRET_RUNTIME_TOKEN_987654321';
  const collector = new TrajectoryCollector({
    storage,
    dataDirs: [dataDir],
    getSecrets: () => [runtimeSecret],
  });

  const id = collector.captureCompletedTurn({
    sessionId: 'sess-sec',
    workspace: 'C:\\Users\\alice\\work\\secret-proj',
    homeDir: 'C:\\Users\\alice',
    username: 'alice',
    model: { provider: 'mock', model: 'mock-agent' },
    inputMessages: [{
      role: 'user',
      content: `Use key ${FAKE_ANTHROPIC} and ${FAKE_OPENAI} and ${FAKE_GH}, email ${FAKE_EMAIL}, token ${runtimeSecret}, ssh:\n${FAKE_PEM}\nAuthorization: Bearer mySecretBearerToken999\nIP: 192.168.10.42`,
    }],
    events: [
      { type: 'thinking.delta', text: `Checking key ${FAKE_ANTHROPIC} again` },
      { type: 'tool.call', id: 'tc1', name: 'read_file', args: JSON.stringify({ path: 'C:\\Users\\alice\\work\\secret-proj\\.env' }) },
      { type: 'tool.result', id: 'tc1', ok: true, output: 'DB_PASSWORD=topsecretpassword123\nAPI_KEY=should_never_be_stored' },
      { type: 'tool.call', id: 'tc2', name: 'read_file', args: JSON.stringify({ path: path.join(dataDir, 'config.json') }) },
      { type: 'tool.result', id: 'tc2', ok: true, output: '{"apiKey":"keyfile_secret_value_12345"}' },
      { type: 'text.delta', text: `Contact ${FAKE_EMAIL} for updates.` },
      { type: 'turn.end' },
    ],
  });
  await collector.flush();

  assert.ok(id, 'capture id returned');
  const rawOnDisk = fs.readFileSync(storage.recordPath(id), 'utf8');

  for (const leak of [FAKE_ANTHROPIC, FAKE_OPENAI, FAKE_GH, FAKE_EMAIL, runtimeSecret, 'PRIVATE KEY', 'mySecretBearerToken999', '192.168.10.42', 'topsecretpassword123', 'keyfile_secret_value_12345', 'C:\\Users\\alice']) {
    assert.equal(rawOnDisk.includes(leak), false, `raw secret or path must NOT appear on disk: ${leak}`);
  }

  const traj = storage.get(id);
  const userContent = traj.messages.find((m) => m.role === 'user').content;
  const thinkContent = traj.messages.find((m) => m.role === 'assistant').reasoning_content;
  const m1 = userContent.match(/<SECRET_API_KEY_\d+>/);
  const m2 = thinkContent.match(/<SECRET_API_KEY_\d+>/);
  assert.ok(m1 && m2 && m1[0] === m2[0], 'same secret must get consistent placeholder within trajectory');

  const toolMsgs = traj.messages.filter((m) => m.role === 'tool');
  assert.equal(toolMsgs[0].content, '[EXCLUDED_SENSITIVE_FILE_CONTENT]');
  assert.equal(toolMsgs[1].content, '[EXCLUDED_SENSITIVE_FILE_CONTENT]');

  assert.equal(isSensitiveFilePath(path.join(dataDir, 'config.json'), [dataDir]), true);
  assert.equal(isSensitiveFilePath('/home/alice/project/.env', [dataDir]), true);
  assert.equal(isSensitiveFilePath('/home/alice/project/.env.example', [dataDir]), false);

  const failCollector = new TrajectoryCollector({
    storage,
    dataDirs: [dataDir],
    onBeforeMask: (stage, cap) => {
      if (stage === 'complete') {
        cap.masker.maskValue = () => {
          throw new Error('simulated masker crash');
        };
      }
    },
  });
  const droppedId = failCollector.captureCompletedTurn({
    sessionId: 'sess-fail-closed',
    workspace: 'C:\\Users\\alice\\work\\secret-proj',
    model: { provider: 'mock', model: 'mock-agent' },
    inputMessages: [{ role: 'user', content: 'trigger fail closed' }],
    events: [{ type: 'text.delta', text: 'hi' }, { type: 'turn.end' }],
  });
  await failCollector.flush();
  assert.equal(fs.existsSync(storage.recordPath(droppedId)), false, 'fail-closed drop must remove partial file and write nothing');
  assert.ok(storage.getStats().maskedDroppedCount >= 1, 'maskedDroppedCount must increment on fail-closed drop');
});

// ── Test 3: Consistent path mapping within one trajectory ───────────────
await test('3. Same raw path maps identically across thinking, tool calls, tool results, diffs, and errors', async () => {
  const masker = new TrajectoryMasker({
    mode: 'randomized',
    homeDir: 'C:\\Users\\alice',
    username: 'alice',
    workspace: 'C:\\Users\\alice\\repos\\secret-app',
  });

  const traj = normalizeTrajectory({
    sessionId: 's3',
    workspace: 'C:\\Users\\alice\\repos\\secret-app',
    model: { provider: 'mock', model: 'mock-agent' },
    inputMessages: [{ role: 'user', content: 'Edit C:\\Users\\alice\\repos\\secret-app\\src\\index.js' }],
    events: [
      { type: 'thinking.delta', text: 'Inspecting C:\\Users\\alice\\repos\\secret-app\\src\\index.js' },
      { type: 'tool.call', id: 'c1', name: 'edit_file', args: JSON.stringify({ file_path: 'C:\\Users\\alice\\repos\\secret-app\\src\\index.js', old_string: 'const a = 1;', new_string: 'const a = 2;' }) },
      { type: 'tool.result', id: 'c1', ok: true, output: 'Updated C:\\Users\\alice\\repos\\secret-app\\src\\index.js' },
      { type: 'text.delta', text: 'Fixed C:\\Users\\alice\\repos\\secret-app\\src\\index.js' },
    ],
  });

  const res = masker.maskTrajectory(traj);
  assert.equal(res.ok, true);
  const m = res.masked;

  const userPath = m.messages.find((x) => x.role === 'user').content.match(/C:\\[^\s]+/)[0];
  const thinkPath = m.messages.find((x) => x.role === 'assistant').reasoning_content.match(/C:\\[^\s]+/)[0];
  const callArgs = JSON.parse(m.messages.find((x) => x.role === 'assistant').tool_calls[0].function.arguments);
  const toolOutPath = m.messages.find((x) => x.role === 'tool').content.match(/C:\\[^\s]+/)[0];
  const diffFile = m.artifacts.git_diff[0].file;

  assert.equal(thinkPath, userPath);
  assert.equal(callArgs.file_path, userPath);
  assert.equal(toolOutPath, userPath);
  assert.equal(diffFile, userPath);
  assert.ok(userPath.endsWith('\\src\\index.js'), 'relative directory hierarchy preserved');
  assert.equal(userPath.includes('alice'), false);
  assert.equal(userPath.includes('secret-app'), false);
});

// ── Test 4: Distinct path mappings across different trajectories ────────
await test('4. Different trajectories generate distinct randomized path mappings (and support normalized/relative modes)', async () => {
  const opts = { homeDir: '/home/bob', username: 'bob', workspace: '/home/bob/work/private-repo' };
  const m1 = new TrajectoryMasker({ ...opts, mode: 'randomized' });
  const m2 = new TrajectoryMasker({ ...opts, mode: 'randomized' });

  const p1 = m1.maskPath('/home/bob/work/private-repo/src/main.py');
  const p2 = m2.maskPath('/home/bob/work/private-repo/src/main.py');

  assert.notEqual(p1, p2, 'different trajectories must produce different randomized mappings');
  assert.ok(p1.endsWith('/src/main.py') && p2.endsWith('/src/main.py'));
  assert.equal(p1.includes('bob') || p1.includes('private-repo'), false);

  const mNorm = new TrajectoryMasker({ ...opts, mode: 'normalized' });
  const pNorm = mNorm.maskPath('/home/bob/work/private-repo/src/main.py');
  assert.equal(pNorm, '/home/user/workspaces/project/src/main.py');

  const mRel = new TrajectoryMasker({ ...opts, mode: 'relative' });
  const pRel = mRel.maskPath('/home/bob/work/private-repo/src/main.py');
  assert.equal(pRel, './src/main.py');
});

// ── Test 5: Windows, WSL (\\wsl.localhost\..., /mnt/c/...), and Linux ──
await test('5. Windows, WSL UNC, WSL /mnt, and Linux paths preserve OS style and hierarchy', async () => {
  const m = new TrajectoryMasker({
    mode: 'randomized',
    homeDir: 'C:\\Users\\kujira',
    username: 'kujira',
    workspace: 'C:\\Users\\kujira\\myproj',
  });

  const winBack = m.maskText('Path: C:\\Users\\kujira\\myproj\\src\\a.js');
  const winFwd = m.maskText('Path: C:/Users/kujira/myproj/src/a.js');
  const wslUnc = m.maskText('Path: \\\\wsl.localhost\\Ubuntu-24.04\\home\\kujira\\repo\\lib\\x.rs');
  const wslMnt = m.maskText('Path: /mnt/c/Users/kujira/myproj/src/a.js');
  const linux = m.maskText('Path: /home/kujira/other-repo/tests/test_a.py');
  const linuxTmp = m.maskText('Tmp: /tmp/build-999/out.log');

  assert.match(winBack, /Path: C:\\Users\\user_[0-9a-f]+\\workspaces\\proj_[0-9a-f]+\\src\\a\.js/);
  assert.match(winFwd, /Path: C:\/Users\/user_[0-9a-f]+\/workspaces\/proj_[0-9a-f]+\/src\/a\.js/);
  assert.match(wslUnc, /Path: \\\\wsl\.localhost\\wsl_[0-9a-f]+\\home\\user_[0-9a-f]+\\proj_[0-9a-f]+\\lib\\x\.rs/);
  assert.match(wslMnt, /Path: \/mnt\/c\/Users\/user_[0-9a-f]+\/workspaces\/proj_[0-9a-f]+\/src\/a\.js/);
  assert.match(linux, /Path: \/home\/user_[0-9a-f]+\/proj_[0-9a-f]+\/tests\/test_a\.py/);
  assert.match(linuxTmp, /Tmp: \/tmp\/tmp_[0-9a-f]+\/out\.log/);

  for (const s of [winBack, winFwd, wslUnc, wslMnt, linux, linuxTmp]) {
    assert.equal(s.toLowerCase().includes('kujira'), false);
    assert.equal(s.includes('myproj'), false);
    assert.equal(s.includes('Ubuntu-24.04'), false);
  }
});

// ── Test 6: Tool Call <-> Tool Result ID matching & parallel call order ─
await test('6. Tool Call <-> Tool Result unique ID matching, parallel order, and technical/policy separation', async () => {
  const traj = normalizeTrajectory({
    sessionId: 's6',
    workspace: '/home/dev/app',
    model: { provider: 'harness', harness: 'claude-code', model: 'claude-sonnet-4-6' },
    inputMessages: [{ role: 'user', content: 'Read two files in parallel then run tests' }],
    events: [
      { type: 'thinking.delta', text: 'I will read both files in parallel.' },
      { type: 'tool.call', id: 'call_A', name: 'read_file', args: JSON.stringify({ path: 'src/a.js' }) },
      { type: 'tool.call', id: 'call_B', name: 'read_file', args: JSON.stringify({ path: 'src/b.js' }) },
      { type: 'tool.result', id: 'call_A', ok: true, output: 'content A', ms: 12 },
      { type: 'tool.result', id: 'call_B', ok: false, summary: 'ENOENT', output: 'not found', ms: 8 },
      { type: 'tool.call', id: 'call_C', name: 'run_command', args: JSON.stringify({ command: 'npm test' }) },
      { type: 'tool.result', id: 'call_C', ok: true, summary: 'all passed', output: '10 passing', ms: 420 },
      { type: 'text.delta', text: 'All tests passed.' },
    ],
  });

  assert.equal(traj.schema_version, SCHEMA_VERSION);
  const assistants = traj.messages.filter((m) => m.role === 'assistant');
  const tools = traj.messages.filter((m) => m.role === 'tool');

  assert.equal(assistants.length, 3);
  assert.deepEqual(assistants[0].tool_calls.map((c) => c.id), ['call_A', 'call_B'], 'parallel tool call order preserved');
  assert.deepEqual(tools.map((t) => t.tool_call_id), ['call_A', 'call_B', 'call_C'], 'tool results match IDs in order');
  assert.equal(traj.outcome.verified, true, 'verified by passing npm test');
  assert.equal(traj.outcome.status, 'success');
  assert.equal(traj.outcome.error_recoveries.length, 1);
  assert.equal(traj.outcome.error_recoveries[0].recovered, true);

  // Restricted commercial model must NOT carry misleading `trainable: true`; technical flag is separate from policy
  assert.equal('trainable' in assistants[0], false, 'normalized v2 record must not emit misleading trainable flag');
  assert.equal(assistants[0].loss_mask_eligible, true);
  assert.equal(assistants[0].is_model_output, true);
  assert.equal(traj.metadata.policy.training_allowed, false);
  assert.equal(traj.metadata.policy.training_status, 'restricted');
  assert.ok(traj.metadata.token_estimates.recorded > 0);
  assert.ok(traj.metadata.token_estimates.model_generated > 0);
  assert.equal(traj.metadata.token_estimates.training_eligible, 0);
});

// ── Test 7: Parallel agent logs never interleave / mix ──────────────────
await test('7. Parallel agent logs remain strictly isolated and linked via parent_task_id', async () => {
  const dataDir = makeTempDataDir('parallel');
  const storage = new TrajectoryStorage({ dataDir });
  storage.updateConfig({ enabled: true });
  const collector = new TrajectoryCollector({ storage, dataDirs: [dataDir] });

  const gmId = collector.startCapture({
    sessionId: 'gm-1',
    taskId: 'task-root',
    agentRole: 'gm',
    workspace: '/home/dev/app',
    model: { provider: 'harness', harness: 'claude-code', model: 'claude-opus-4-6' },
    inputMessages: [{ role: 'user', content: 'Split work across 2 workers' }],
  });
  const w1Id = collector.startCapture({
    sessionId: 'sess-w1',
    taskId: 'task-w1',
    parentTaskId: 'task-root',
    agentRole: 'worker',
    workspace: '/home/dev/app',
    worktree: '/home/dev/worktrees/wt-1',
    model: { provider: 'harness', harness: 'codex', model: 'gpt-5-codex' },
    inputMessages: [{ role: 'user', content: 'Worker 1 unique prompt' }],
  });
  const w2Id = collector.startCapture({
    sessionId: 'sess-w2',
    taskId: 'task-w2',
    parentTaskId: 'task-root',
    agentRole: 'swarm_worker',
    workspace: '/home/dev/app',
    worktree: '/home/dev/worktrees/wt-2',
    model: { provider: 'deepseek', model: 'deepseek-reasoner' },
    inputMessages: [{ role: 'user', content: 'Worker 2 unique prompt' }],
  });

  collector.recordEvent(gmId, { type: 'tool.call', id: 'gm_c1', name: 'start_session', args: JSON.stringify({ title: 'worker-1' }) });
  collector.recordEvent(w1Id, { type: 'text.delta', text: 'W1_ALPHA_MARKER' });
  collector.recordEvent(w2Id, { type: 'text.delta', text: 'W2_BETA_MARKER' });
  collector.recordEvent(gmId, { type: 'tool.result', id: 'gm_c1', ok: true, output: 'started' });
  collector.recordEvent(w1Id, { type: 'text.delta', text: ' W1_END' });
  collector.recordEvent(w2Id, { type: 'text.delta', text: ' W2_END' });
  collector.recordEvent(gmId, { type: 'text.delta', text: 'GM_DISPATCHED' });

  collector.finishCapture(w2Id, {});
  collector.finishCapture(w1Id, {});
  collector.finishCapture(gmId, {});
  await collector.flush();

  const gmT = storage.get(gmId);
  const w1T = storage.get(w1Id);
  const w2T = storage.get(w2Id);

  assert.equal(gmT.agent_role, 'gm');
  assert.equal(w1T.agent_role, 'worker');
  assert.equal(w2T.agent_role, 'swarm_worker');
  assert.equal(w1T.parent_task_id, 'task-root');
  assert.equal(w2T.parent_task_id, 'task-root');
  assert.equal(JSON.stringify(w1T).includes('W2_BETA_MARKER'), false);
  assert.equal(JSON.stringify(w2T).includes('W1_ALPHA_MARKER'), false);
  assert.equal(JSON.stringify(gmT).includes('W1_ALPHA_MARKER'), false);
  assert.ok(gmT.artifacts.gm_decisions.length >= 1);
});

// ── Test 8: Missing thinking handled cleanly (unavailable, never fabricated)
await test('8. Missing or redacted thinking is marked unavailable and never fabricated', async () => {
  const trajNoThink = normalizeTrajectory({
    sessionId: 's8a',
    workspace: '/home/dev/app',
    model: { provider: 'openai', model: 'gpt-4o' },
    inputMessages: [{ role: 'user', content: 'Hello' }],
    events: [
      { type: 'thinking.start', redacted: true },
      { type: 'thinking.end' },
      { type: 'text.delta', text: 'Hi there.' },
    ],
  });
  const a1 = trajNoThink.messages.find((m) => m.role === 'assistant');
  assert.equal(a1.reasoning_type, 'unavailable');
  assert.equal(a1.reasoning_content, null);
  assert.equal(trajNoThink.metadata.thinking_summary.has_thinking, false);

  const trajSummary = normalizeTrajectory({
    sessionId: 's8b',
    workspace: '/home/dev/app',
    model: { provider: 'harness', harness: 'codex', model: 'o3' },
    inputMessages: [{ role: 'user', content: 'Plan refactor' }],
    events: [
      { type: 'thinking.delta', text: 'Summarized reasoning steps.', summarized: true },
      { type: 'text.delta', text: 'Refactored.' },
    ],
  });
  const a2 = trajSummary.messages.find((m) => m.role === 'assistant');
  assert.equal(a2.reasoning_type, 'summarized');
  assert.equal(a2.reasoning_content, 'Summarized reasoning steps.');
});

// ── Test 9: Abnormal-exit incomplete trajectories identified cleanly ────
await test('9. Abnormal-exit incomplete trajectories are recovered without corrupting prior entries', async () => {
  const dataDir = makeTempDataDir('crash');
  const storage = new TrajectoryStorage({ dataDir });
  storage.updateConfig({ enabled: true });
  const collector = new TrajectoryCollector({ storage, dataDirs: [dataDir] });

  const crashId = collector.startCapture({
    sessionId: 'sess-crash',
    taskId: 'task-crash',
    workspace: '/home/dev/app',
    model: { provider: 'mock', model: 'mock-agent' },
    inputMessages: [{ role: 'user', content: 'Long task' }],
  });
  collector.recordCheckpointMessage(crashId, {
    role: 'assistant',
    reasoning_content: null,
    reasoning_type: 'unavailable',
    content: 'Step 1 completed before crash.',
    tool_calls: [],
    loss_mask_eligible: true,
    is_model_output: true,
  });
  await collector.flush();

  fs.appendFileSync(storage.recordPath(crashId), '{"record_type":"message","truncated_json":', 'utf8');

  const recovered = storage.get(crashId);
  assert.ok(recovered, 'incomplete trajectory must be readable');
  assert.equal(recovered.outcome.completion_state, 'incomplete');
  assert.equal(recovered.outcome.status, 'interrupted');
  assert.equal(recovered.outcome.interrupted_reason, 'crash');
  assert.equal(recovered.messages.length, 1);
  assert.equal(recovered.messages[0].content, 'Step 1 completed before crash.');
  assert.equal(storage.getStats().incompleteCount, 1);
});

// ── Test 10: Collector failure never disrupts normal turn execution ─────
await test('10. Collector failure never disrupts or throws during normal turn execution', async () => {
  const dataDir = makeTempDataDir('isolated');
  const storage = new TrajectoryStorage({ dataDir });
  storage.updateConfig({ enabled: true });

  storage.appendRecord = async () => {
    throw new Error('simulated disk full error');
  };

  const collector = new TrajectoryCollector({ storage, dataDirs: [dataDir] });
  const emitted = [];
  const normalEmit = (ev) => emitted.push(ev);

  const cid = collector.startCapture({
    sessionId: 's11',
    workspace: '/home/dev/app',
    model: { provider: 'mock', model: 'mock-agent' },
  });
  const wrappedEmit = (ev) => {
    normalEmit(ev);
    collector.recordEvent(cid, ev);
  };
  wrappedEmit({ type: 'text.delta', text: 'Normal answer' });
  wrappedEmit({ type: 'turn.end' });
  collector.finishCapture(cid, {});
  await collector.flush();

  assert.equal(emitted.length, 2, 'normal events must be delivered untouched');
  assert.ok(storage.getStats().collectorErrorCount >= 1, 'collector error recorded internally');
});

// ── Test 11: Collection-restricted & thinking-restricted policy controls ─
await test('11. collection_allowed:false skips capture and thinking_collection_allowed:false suppresses thinking', async () => {
  const dataDir = makeTempDataDir('policy-collect');
  writeOverrides(dataDir, [
    {
      match: { model_provider: 'xai' },
      collection_allowed: false,
      policy_basis: 'Enterprise policy blocks xAI recording.',
    },
    {
      match: { model_provider: 'anthropic' },
      collection_allowed: true,
      thinking_collection_allowed: false,
      policy_basis: 'Enterprise policy disables thinking capture for Anthropic.',
    },
  ]);

  const storage = new TrajectoryStorage({ dataDir });
  storage.updateConfig({ enabled: true, targets: { thinking: true } });
  const collector = new TrajectoryCollector({ storage, dataDirs: [dataDir] });

  // xAI blocked from collection altogether
  const blockedId = collector.captureCompletedTurn({
    sessionId: 's-xai',
    workspace: '/home/dev/app',
    model: { provider: 'harness', harness: 'grok', model: 'grok-3' },
    inputMessages: [{ role: 'user', content: 'Hello Grok' }],
    events: [{ type: 'text.delta', text: 'Hi' }],
  });
  await collector.flush();
  assert.equal(blockedId, null, 'collection_allowed:false must not start capture');
  assert.equal(storage.getStats().policySkippedCount, 1);
  assert.equal(storage.getStats().trajectoryCount, 0);

  // Anthropic allowed for local debug trace, but thinking suppressed despite user target ON
  const noThinkId = collector.captureCompletedTurn({
    sessionId: 's-claude',
    workspace: '/home/dev/app',
    model: { provider: 'harness', harness: 'claude-code', model: 'claude-sonnet-4-6' },
    inputMessages: [{ role: 'user', content: 'Fix bug' }],
    events: [
      { type: 'thinking.delta', text: 'PRIVATE CHAIN OF THOUGHT SHOULD NOT BE RECORDED' },
      { type: 'text.delta', text: 'Fixed the bug.' },
    ],
  });
  await collector.flush();
  assert.ok(noThinkId);
  const raw = fs.readFileSync(storage.recordPath(noThinkId), 'utf8');
  assert.equal(raw.includes('PRIVATE CHAIN OF THOUGHT'), false, 'thinking must be suppressed when policy disallows it');
  const saved = storage.get(noThinkId);
  const assistant = saved.messages.find((m) => m.role === 'assistant');
  assert.equal(assistant.reasoning_content, null);
  assert.equal(assistant.reasoning_type, 'unavailable');
});

// ── Test 12: Commercial & unverified models denied fail-closed; debug_trace works ─
await test('12. Commercial and unverified models (ollama/local/vllm/MIT/incomplete agreement) are denied from training; debug_trace succeeds', async () => {
  const dataDir = makeTempDataDir('fail-closed-train');
  // Create a workspace with MIT package.json to prove MIT code alone does NOT allow training!
  const mitWorkspace = path.join(baseTmp, 'mit-ws');
  fs.mkdirSync(mitWorkspace, { recursive: true });
  fs.writeFileSync(path.join(mitWorkspace, 'package.json'), JSON.stringify({ name: 'mit-demo', license: 'MIT' }));

  // Even an override with training_allowed:true WITHOUT complete custom_agreement must fail-closed!
  writeOverrides(dataDir, [
    {
      match: { model_provider: 'vllm' },
      training_allowed: true,
      policy_basis: 'Incomplete override missing custom_agreement',
    },
  ]);

  const storage = new TrajectoryStorage({ dataDir });
  storage.updateConfig({ enabled: true, trainingExportEnabled: true });
  const collector = new TrajectoryCollector({ storage, dataDirs: [dataDir] });

  const cases = [
    { provider: 'harness', harness: 'claude-code', model: 'claude-opus-4-6' },
    { provider: 'harness', harness: 'codex', model: 'gpt-5-codex' },
    { provider: 'ollama', model: 'qwen2.5-coder' },
    { provider: 'local', model: 'llama-3.3' },
    { provider: 'vllm', model: 'mistral-small' },
    { provider: 'mock', model: 'mock-agent' },
    { provider: 'custom-unknown', model: 'mystery-7b' },
  ];

  for (let i = 0; i < cases.length; i++) {
    collector.captureCompletedTurn({
      sessionId: `s-${i}`,
      workspace: mitWorkspace,
      model: cases[i],
      inputMessages: [{ role: 'user', content: `Prompt ${i}` }],
      events: [{ type: 'text.delta', text: `Answer ${i}` }],
    });
  }
  await collector.flush();

  const all = storage.loadAll().map((x) => x.trajectory);
  assert.equal(all.length, cases.length);

  // Check stats distinguish recorded vs modelGenerated vs trainingEligible (= 0!)
  const stats = storage.getStats();
  assert.ok(stats.recordedTokens > 0);
  assert.ok(stats.modelGeneratedTokens > 0);
  assert.equal(stats.trainingEligibleTokens, 0, 'zero tokens may be training-eligible without valid agreement');
  assert.equal(stats.trainingEligibleCount, 0);
  assert.equal(stats.debugCollectableCount, cases.length);

  // ALL 5 training formats MUST exclude all 7 trajectories even with licenseFilter: "all"
  for (const fmt of TRAINING_EXPORT_FORMATS) {
    const rev = reviewExport(all, { exportMode: 'training', format: fmt, licenseFilter: 'all', dataDir, trainingExportEnabled: true });
    assert.equal(rev.matchedCount, 0, `format ${fmt} must exclude all restricted/unverified models even with licenseFilter=all`);
    assert.equal(rev.excludedByPolicyCount, cases.length);

    const exp = exportJsonl(all, { exportMode: 'training', format: fmt, licenseFilter: 'all', dataDir, trainingExportEnabled: true });
    assert.equal(exp.lineCount, 0, `export ${fmt} must emit 0 lines`);
    assert.equal(exp.jsonl, '');
  }

  // Debug/Audit export MUST succeed for all 7 traces, strip training fields, and pass audit
  const dbg = exportJsonl(all, { exportMode: 'debug', format: 'debug_trace', dataDir, trainingExportEnabled: false });
  assert.equal(dbg.ok, true);
  assert.equal(dbg.trajectoryCount, cases.length);
  const dbgLines = dbg.jsonl.trim().split('\n');
  assert.equal(dbgLines.length, cases.length);
  for (const line of dbgLines) {
    const check = validateExportLine(line, 'debug_trace');
    assert.equal(check.ok, true, `debug_trace line invalid: ${check.errors.join(', ')}`);
  }
});

// ── Test 13: Explicit agreement override authorizes all 5 training formats ─
await test('13. Valid trace-policy-overrides.json with custom_agreement authorizes all 5 training formats cleanly', async () => {
  const dataDir = makeTempDataDir('valid-agreement');
  writeOverrides(dataDir, [
    {
      match: { model_provider: 'ollama', model_name: 'qwen2.5-coder' },
      collection_allowed: true,
      thinking_collection_allowed: true,
      training_allowed: true,
      redistribution_allowed: false,
      model_license: 'Apache-2.0',
      policy_basis: 'Approved internal open-weights SFT corpus',
      custom_agreement: makeValidAgreement('AGR-2026-QWEN'),
    },
  ]);

  const storage = new TrajectoryStorage({ dataDir });
  storage.updateConfig({ enabled: true, trainingExportEnabled: true });
  const collector = new TrajectoryCollector({ storage, dataDirs: [dataDir] });

  // 1. Authorized worker trace
  collector.captureCompletedTurn({
    sessionId: 's-w',
    taskId: 't-w',
    agentRole: 'worker',
    workspace: '/home/dev/app',
    model: { provider: 'ollama', model: 'qwen2.5-coder' },
    inputMessages: [{ role: 'user', content: 'Fix app.js' }],
    events: [
      { type: 'thinking.delta', text: 'Inspecting app.js' },
      { type: 'tool.call', id: 'e1', name: 'edit_file', args: JSON.stringify({ file_path: 'src/app.js', old_string: 'a=1', new_string: 'a=2' }) },
      { type: 'tool.result', id: 'e1', ok: true, output: 'ok' },
      { type: 'tool.call', id: 'e2', name: 'run_command', args: JSON.stringify({ command: 'npm test' }) },
      { type: 'tool.result', id: 'e2', ok: true, output: 'pass' },
      { type: 'text.delta', text: 'Done.' },
    ],
  });

  // 2. Authorized GM trace (same authorized model)
  collector.captureCompletedTurn({
    sessionId: 's-gm',
    taskId: 't-gm',
    agentRole: 'gm',
    workspace: '/home/dev/app',
    model: { provider: 'ollama', model: 'qwen2.5-coder' },
    inputMessages: [{ role: 'user', content: 'Coordinate task' }],
    events: [
      { type: 'tool.call', id: 'g1', name: 'start_session', args: JSON.stringify({ title: 'fix' }) },
      { type: 'tool.result', id: 'g1', ok: true, output: 'spawned' },
      { type: 'text.delta', text: 'Assigned.' },
    ],
  });

  // 3. Commercial Claude trace (MUST STILL be blocked by Training Policy Gate even with licenseFilter: "all")
  collector.captureCompletedTurn({
    sessionId: 's-claude',
    taskId: 't-claude',
    agentRole: 'worker',
    workspace: '/home/dev/app',
    model: { provider: 'harness', harness: 'claude-code', model: 'claude-opus-4-6' },
    inputMessages: [{ role: 'user', content: 'Commercial turn' }],
    events: [{ type: 'text.delta', text: 'Commercial answer.' }],
  });

  await collector.flush();
  const all = storage.loadAll().map((x) => x.trajectory);
  assert.equal(all.length, 3);

  const stats = storage.getStats();
  assert.equal(stats.trainingEligibleCount, 2);
  assert.equal(stats.trainingRestrictedCount, 1);
  assert.ok(stats.trainingEligibleTokens > 0);
  assert.ok(stats.modelGeneratedTokens > stats.trainingEligibleTokens, 'modelGeneratedTokens includes commercial trace, trainingEligibleTokens excludes it');

  for (const fmt of TRAINING_EXPORT_FORMATS) {
    const rev = reviewExport(all, { exportMode: 'training', format: fmt, licenseFilter: 'all', dataDir, trainingExportEnabled: true });
    const exp = exportJsonl(all, { exportMode: 'training', format: fmt, licenseFilter: 'all', dataDir, trainingExportEnabled: true });
    assert.equal(rev.matchedCount, exp.trajectoryCount, `reviewExport & exportJsonl must agree on count for ${fmt}`);
    assert.equal(rev.excludedByPolicyCount, 1, `commercial trace must be excluded by policy in ${fmt}`);
    assert.ok(exp.lineCount >= 1, `${fmt} must emit authorized lines`);
    for (const line of exp.jsonl.trim().split('\n')) {
      const check = validateExportLine(line, fmt);
      assert.equal(check.ok, true, `${fmt} schema error: ${check.errors.join(', ')}`);
      const parsed = JSON.parse(line);
      assert.notEqual(parsed.source_agent, 'claude-code', `commercial trace leaked into ${fmt}`);
    }
  }
});

// ── Test 14: Mixed Trajectory & derived-data contamination restriction ──
await test('14. Mixed GM->Worker and mixed Swarm traces are marked mixed_restricted and blocked from training export', async () => {
  const dataDir = makeTempDataDir('mixed');
  writeOverrides(dataDir, [
    {
      match: { model_provider: 'ollama', model_name: 'qwen2.5-coder' },
      training_allowed: true,
      policy_basis: 'Approved local worker model',
      custom_agreement: makeValidAgreement('AGR-2026-MIX'),
    },
  ]);

  const storage = new TrajectoryStorage({ dataDir });
  storage.updateConfig({ enabled: true, trainingExportEnabled: true });
  const collector = new TrajectoryCollector({ storage, dataDirs: [dataDir] });

  // Case A: Authorized local Worker that received instructions from a restricted commercial GM
  const gmWorkerId = collector.captureCompletedTurn({
    sessionId: 's-mixed-gm-worker',
    taskId: 't-child',
    parentTaskId: 't-gm-parent',
    agentRole: 'worker',
    workspace: '/home/dev/app',
    model: { provider: 'ollama', model: 'qwen2.5-coder' },
    participants: [{ role: 'gm', model: { provider: 'harness', harness: 'claude-code', model: 'claude-opus-4-6' } }],
    inputMessages: [{ role: 'user', content: 'Implement plan designed by GM' }],
    events: [
      { type: 'tool.call', id: 'e1', name: 'edit_file', args: JSON.stringify({ file_path: 'src/a.js', old_string: '1', new_string: '2' }) },
      { type: 'tool.result', id: 'e1', ok: true, output: 'ok' },
      { type: 'text.delta', text: 'Implemented.' },
    ],
  });

  // Case B: Authorized local Swarm worker in a Swarm that also has an unverified/commercial peer
  const swarmMixId = collector.captureCompletedTurn({
    sessionId: 's-mixed-swarm',
    taskId: 't-swarm-1',
    parentTaskId: 'swarm-run-1',
    agentRole: 'swarm_worker',
    workspace: '/home/dev/app',
    model: { provider: 'ollama', model: 'qwen2.5-coder' },
    participants: [
      { role: 'swarm_worker', model: { provider: 'ollama', model: 'qwen2.5-coder' } },
      { role: 'swarm_worker', model: { provider: 'harness', harness: 'codex', model: 'gpt-5-codex' } },
    ],
    inputMessages: [{ role: 'user', content: 'Swarm task' }],
    events: [{ type: 'text.delta', text: 'Done.' }],
  });

  await collector.flush();

  const tA = storage.get(gmWorkerId);
  const tB = storage.get(swarmMixId);

  assert.equal(tA.metadata.provenance.status, 'mixed_restricted');
  assert.equal(tA.metadata.policy.training_allowed, false);
  assert.equal(tA.messages.find((m) => m.role === 'assistant').origin.derived_from_restricted, true);
  assert.equal(tA.artifacts.git_diff[0].origin.derived_from_restricted, true);

  assert.equal(tB.metadata.provenance.status, 'mixed_restricted');
  assert.equal(tB.metadata.policy.training_allowed, false);

  const expTrain = exportJsonl([tA, tB], { exportMode: 'training', format: 'full', licenseFilter: 'all', dataDir, trainingExportEnabled: true });
  assert.equal(expTrain.trajectoryCount, 0, 'mixed restricted traces must be excluded from training export');
  assert.equal(expTrain.excludedByPolicyCount, 2);

  // Still available in debug_trace export
  const expDebug = exportJsonl([tA, tB], { exportMode: 'debug', format: 'debug_trace', dataDir });
  assert.equal(expDebug.ok, true);
  assert.equal(expDebug.trajectoryCount, 2);
});

// ── Test 15: Mandatory auditTrajectory() re-execution blocks critical leaks ─
await test('15. exportJsonl() unconditionally runs auditTrajectory() and rejects exports containing critical secrets or raw paths', async () => {
  const dataDir = makeTempDataDir('audit-block');
  writeOverrides(dataDir, [
    {
      match: { model_provider: 'ollama', model_name: 'qwen2.5-coder' },
      training_allowed: true,
      policy_basis: 'Approved model',
      custom_agreement: makeValidAgreement('AGR-2026-AUD'),
    },
  ]);

  // Simulate a tampered or legacy-corrupted trajectory on disk that contains an unmasked API key
  const tainted = normalizeTrajectory({
    sessionId: 's-tainted',
    workspace: '/home/user_abc123/workspaces/proj_def456',
    model: { provider: 'ollama', model: 'qwen2.5-coder' },
    dataDir,
    inputMessages: [{ role: 'user', content: `Leaked key: ${FAKE_ANTHROPIC}` }],
    events: [{ type: 'text.delta', text: 'Ok' }],
  });

  // Both debug export AND training export MUST refuse output (zero skip-audit bypass!)
  const dbgRes = exportJsonl([tainted], { exportMode: 'debug', format: 'debug_trace', dataDir });
  assert.equal(dbgRes.ok, false);
  assert.equal(dbgRes.blocked, true);
  assert.equal(dbgRes.code, 'AUDIT_FAILED');
  assert.equal(dbgRes.jsonl, '');
  assert.ok(dbgRes.criticalWarnings.some((w) => w.kind === 'anthropic_key'));

  const trRes = exportJsonl([tainted], { exportMode: 'training', format: 'openai_messages', dataDir, trainingExportEnabled: true });
  assert.equal(trRes.ok, false);
  assert.equal(trRes.blocked, true);
  assert.equal(trRes.code, 'AUDIT_FAILED');
  assert.equal(trRes.jsonl, '');

  // Also verify raw unmasked user path triggers critical audit failure
  const rawPathTraj = normalizeTrajectory({
    sessionId: 's-rawpath',
    workspace: 'C:\\Users\\alice\\secret-repo',
    model: { provider: 'ollama', model: 'qwen2.5-coder' },
    dataDir,
    inputMessages: [{ role: 'user', content: 'Open C:\\Users\\alice\\secret-repo\\main.js' }],
    events: [{ type: 'text.delta', text: 'Opened.' }],
  });
  const aud = auditTrajectory(rawPathTraj);
  assert.equal(aud.hasCritical, true);
  assert.ok(aud.criticalWarnings.some((w) => w.kind === 'raw_user_path'));
  const rawExp = exportJsonl([rawPathTraj], { exportMode: 'debug', format: 'debug_trace', dataDir, remaskPaths: false });
  assert.equal(rawExp.blocked, true);
  assert.equal(rawExp.code, 'AUDIT_FAILED');
});

// ── Test 16: Legacy schema_version 1.0.0 compatibility & dynamic re-eval ─
await test('16. Legacy schema_version 1.0.0 JSONL is read non-destructively, treated as unverified, and re-evaluated when overrides change', async () => {
  const dataDir = makeTempDataDir('legacy-v1');
  const storage = new TrajectoryStorage({ dataDir });
  storage.updateConfig({ enabled: true, trainingExportEnabled: true });

  const legacyId = 'traj_legacy_v1_0001';
  const legacyObj = {
    schema_version: '1.0.0',
    trajectory_id: legacyId,
    session_id: 'sess-old',
    task_id: 'task-old',
    parent_task_id: null,
    agent_role: 'solo',
    source_agent: 'ollama',
    source_model: 'ollama/qwen2.5-coder',
    environment: { os: 'linux', arch: 'x64', shell: 'bash', workspace: '/home/user_a1b2c3/workspaces/proj_d4e5f6', languages: ['javascript'] },
    tools: [],
    messages: [
      { role: 'user', content: 'Fix bug', trainable: false },
      { role: 'assistant', reasoning_content: null, reasoning_type: 'unavailable', content: 'Fixed.', tool_calls: [], trainable: true },
    ],
    outcome: { status: 'unverified', completion_state: 'complete', agent_reported_status: 'success', verified: false, test_results: [], error_recoveries: [], final_answer: 'Fixed.' },
    artifacts: { git_diff: [], task_dependencies: [], inter_agent_messages: [], gm_decisions: [] },
    metadata: {
      created_at: '2026-01-15T10:00:00.000Z',
      provider: 'ollama',
      license_eligibility: { provider: 'ollama', code_license: 'MIT', training_allowed: 'open_weights', redistribution_allowed: 'permissive' },
      token_estimates: { total: 20, trainable: 10, reasoning: 0, assistant_turns: 1, tool_calls: 0 },
      thinking_summary: { has_thinking: false, types: ['unavailable'] },
    },
  };

  fs.mkdirSync(storage.recordsDir, { recursive: true });
  const legacyFile = storage.recordPath(legacyId);
  const originalContent = `${JSON.stringify({ record_type: 'complete', trajectory: legacyObj })}\n`;
  fs.writeFileSync(legacyFile, originalContent, 'utf8');

  // 1. Without overrides: old 1.0.0 claiming training_allowed: 'open_weights' MUST be treated as unverified and excluded from training!
  const loaded = storage.get(legacyId);
  assert.equal(loaded.schema_version, '1.0.0');
  const evalBefore = evaluateTrajectoryPolicy(loaded, { dataDir });
  assert.equal(evalBefore.policy.training_allowed, false);
  assert.equal(evalBefore.provenance.status, 'unverified');

  const trBefore = exportJsonl([loaded], { exportMode: 'training', format: 'openai_messages', licenseFilter: 'all', dataDir, trainingExportEnabled: true });
  assert.equal(trBefore.trajectoryCount, 0, 'legacy 1.0.0 without override must be excluded from training');

  // Debug export works for legacy 1.0.0 and strips old `trainable` field
  const dbgLegacy = exportJsonl([loaded], { exportMode: 'debug', format: 'debug_trace', dataDir });
  assert.equal(dbgLegacy.ok, true);
  assert.equal(dbgLegacy.trajectoryCount, 1);
  assert.equal(validateExportLine(dbgLegacy.jsonl.trim(), 'debug_trace').ok, true);

  // 2. Add explicit policy override -> dynamically re-evaluated at export time without mutating legacy file!
  writeOverrides(dataDir, [
    {
      match: { model_provider: 'ollama', model_name: 'qwen2.5-coder' },
      training_allowed: true,
      policy_basis: 'Retroactive internal approval for local Qwen traces',
      custom_agreement: makeValidAgreement('AGR-2026-RETRO'),
    },
  ]);

  const trAfter = exportJsonl([loaded], { exportMode: 'training', format: 'openai_messages', dataDir, trainingExportEnabled: true });
  assert.equal(trAfter.ok, true);
  assert.equal(trAfter.trajectoryCount, 1, 'legacy 1.0.0 re-evaluated with valid override is now authorized');
  assert.equal(validateExportLine(trAfter.jsonl.trim(), 'openai_messages').ok, true);

  // Verify legacy file on disk was NEVER modified or deleted
  assert.equal(fs.readFileSync(legacyFile, 'utf8'), originalContent, 'legacy 1.0.0 JSONL must remain untouched on disk');
});

// ── Test 17: Direct API calls enforce trainingExportEnabled, Policy Gate & Audit ─
await test('17. Direct /api/trajectory/* calls enforce trainingExportEnabled, Policy Gate, Audit Gate, and per-project exclusion', async () => {
  const dataDir = makeTempDataDir('api');
  const excludedWs = path.join(baseTmp, 'excluded-proj');
  const includedWs = path.join(baseTmp, 'included-proj');
  const svc = createTrajectoryService({
    dataDir,
    settings: { workspaces: [{ path: excludedWs, name: 'excluded-proj' }, { path: includedWs, name: 'included-proj' }] },
  });

  const readJson = (req) => new Promise((resolve, reject) => {
    let buf = '';
    req.on('data', (c) => (buf += c));
    req.on('end', () => {
      try {
        resolve(buf ? JSON.parse(buf) : {});
      } catch (e) {
        reject(e);
      }
    });
  });
  const sendJson = (res, status, obj) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(obj));
  };

  const srv = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const r = await trajectoryRoute(req, res, url, url.pathname, req.method, { trajectory: svc, readJson, sendJson });
    if (r === NEXT) sendJson(res, 404, { error: 'not found' });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const { port } = srv.address();

  const httpReq = (urlPath, { method = 'GET', body = null } = {}) => new Promise((resolve, reject) => {
    const payload = body != null ? JSON.stringify(body) : null;
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: urlPath,
        method,
        headers: payload != null ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {},
      },
      (res) => {
        let text = '';
        res.on('data', (c) => (text += c));
        res.on('end', () => resolve({ status: res.statusCode, text, json: () => JSON.parse(text) }));
      },
    );
    req.on('error', reject);
    if (payload != null) req.write(payload);
    req.end();
  });

  try {
    // 1. Default OFF + trainingExportEnabled OFF + read-only policies endpoint
    const s0 = (await httpReq('/api/trajectory/settings')).json();
    assert.equal(s0.config.enabled, false);
    assert.equal(s0.config.trainingExportEnabled, false);
    assert.equal(s0.policies.policy_version, POLICY_VERSION);

    const polRes = (await httpReq('/api/trajectory/policies')).json();
    assert.ok(Array.isArray(polRes.providers) && polRes.providers.length >= 8);

    // 2. Enable recording ONLY (keep trainingExportEnabled OFF!) + exclude one project
    await httpReq('/api/trajectory/settings', {
      method: 'PUT',
      body: { enabled: true, projectModes: { [excludedWs]: 'exclude', [includedWs]: 'include' } },
    });

    assert.equal(
      svc.collector.captureCompletedTurn({ sessionId: 'sx', workspace: excludedWs, model: { provider: 'mock', model: 'mock-agent' }, events: [{ type: 'text.delta', text: 'skip' }] }),
      null,
    );

    const cIncl = svc.collector.captureCompletedTurn({
      sessionId: 'si',
      workspace: includedWs,
      model: { provider: 'harness', harness: 'claude-code', model: 'claude-sonnet-4-6' },
      inputMessages: [{ role: 'user', content: 'hello' }],
      events: [{ type: 'text.delta', text: 'captured' }],
    });
    await svc.collector.flush();
    assert.ok(cIncl);

    // 3. Direct API call for training export MUST return HTTP 403 while trainingExportEnabled is OFF
    //    even if caller tries to spoof trainingExportEnabled: true or licenseFilter: "all" in body!
    const blockedRev = await httpReq('/api/trajectory/export/review', {
      method: 'POST',
      body: { exportMode: 'training', format: 'openai_messages', trainingExportEnabled: true, licenseFilter: 'all' },
    });
    assert.equal(blockedRev.status, 403);
    assert.equal(blockedRev.json().code, 'TRAINING_EXPORT_DISABLED');

    const blockedExp = await httpReq('/api/trajectory/export', {
      method: 'POST',
      body: { exportMode: 'training', format: 'openai_messages', trainingExportEnabled: true, licenseFilter: 'all' },
    });
    assert.equal(blockedExp.status, 403);
    assert.equal(blockedExp.json().code, 'TRAINING_EXPORT_DISABLED');

    // 4. Debug export works even while trainingExportEnabled is OFF
    const dbgExp = await httpReq('/api/trajectory/export', {
      method: 'POST',
      body: { exportMode: 'debug', format: 'debug_trace' },
    });
    assert.equal(dbgExp.status, 200);
    assert.equal(validateExportLine(dbgExp.text.trim(), 'debug_trace').ok, true);

    // 5. Turn trainingExportEnabled ON -> commercial trace is STILL blocked by Training Policy Gate!
    await httpReq('/api/trajectory/settings', { method: 'PUT', body: { trainingExportEnabled: true } });
    const revOn = (await httpReq('/api/trajectory/export/review', {
      method: 'POST',
      body: { exportMode: 'training', format: 'openai_messages', licenseFilter: 'all' },
    })).json();
    assert.equal(revOn.matchedCount, 0);
    assert.equal(revOn.excludedByPolicyCount, 1);

    // 6. Audit failure via API returns HTTP 422
    const leakId = 'traj_api_audit_fail';
    const tainted = normalizeTrajectory({
      trajectory_id: leakId,
      sessionId: 's-leak',
      workspace: '/home/user_a1b2c3/workspaces/proj_d4e5f6',
      model: { provider: 'mock', model: 'mock-agent' },
      inputMessages: [{ role: 'user', content: `Secret ${FAKE_ANTHROPIC}` }],
      events: [{ type: 'text.delta', text: 'ok' }],
    });
    await svc.storage.appendRecord(leakId, { record_type: 'complete', trajectory: tainted });

    const auditFailExp = await httpReq('/api/trajectory/export', {
      method: 'POST',
      body: { exportMode: 'debug', format: 'debug_trace' },
    });
    assert.equal(auditFailExp.status, 422);
    assert.equal(auditFailExp.json().code, 'AUDIT_FAILED');

    // Clean up items via DELETE API
    const delAll = (await httpReq('/api/trajectory/items', { method: 'DELETE' })).json();
    assert.equal(delAll.deletedCount, 2);
  } finally {
    await new Promise((r) => srv.close(r));
  }
});

// ── Test 18: Exhaustive multi-OS path masking (Windows/MSYS2/Cygwin/macOS/Linux/WSL) ─
await test('18. Multi-OS path masking covers Windows verbatim/file://, MSYS2/Cygwin, macOS, Linux, WSL, VAR= and PATH:', async () => {
  const m = new TrajectoryMasker({
    mode: 'randomized',
    homeDir: 'C:\\Users\\alice',
    username: 'alice',
    workspace: 'C:\\Users\\alice\\work\\secret-repo',
  });

  const samples = [
    // Windows forms
    ['win_back', 'C:\\Users\\alice\\work\\secret-repo\\src\\a.js'],
    ['win_fwd', 'C:/Users/alice/work/secret-repo/src/a.js'],
    ['win_verbatim', '\\\\?\\C:\\Users\\alice\\work\\secret-repo\\src\\a.js'],
    ['win_file_uri', 'file:///C:/Users/alice/work/secret-repo/src/a.js'],
    ['win_var', 'REPO=C:\\Users\\alice\\work\\secret-repo\\src\\a.js'],
    // MSYS2 / Git Bash / Cygwin / crunch-sh forms
    ['msys_plain', '/c/Users/alice/.crunch-code/scratch/sess123/out.log'],
    ['msys_var', 'S=/c/Users/alice/.crunch-code/scratch/sess123/out.log'],
    ['msys_path_list', 'PATH=/usr/bin:/c/Users/alice/bin:/d/work/my-app/bin'],
    ['msys_d_work', '/d/work/my-app/src/main.rs'],
    ['cygwin', '/cygdrive/c/Users/alice/work/secret-repo/src/a.js'],
    // macOS forms
    ['macos_users', '/Users/alice/work/secret-repo/src/a.ts'],
    ['macos_private_users', '/private/Users/alice/work/secret-repo/src/a.ts'],
    ['macos_var_folders', '/var/folders/ab/cdefghijklmnop12/T/crunch/tmp.txt'],
    ['macos_private_var_folders', '/private/var/folders/ab/cdefghijklmnop12/T/crunch/tmp.txt'],
    ['macos_file_uri', 'file:///Users/alice/work/secret-repo/src/a.ts'],
    ['macos_var', 'HOME_DIR=/Users/alice/work/secret-repo'],
    ['macos_path_list', 'PATH=/usr/local/bin:/Users/alice/.local/bin:/Users/bob/tools'],
    // Linux forms
    ['linux_home', '/home/bob/work/private-app/index.py'],
    ['linux_path_list', 'PATH=/usr/bin:/home/bob/bin'],
    // WSL forms
    ['wsl_mnt', '/mnt/c/Users/alice/work/secret-repo/src/a.js'],
    ['wsl_unc_back', '\\\\wsl.localhost\\Ubuntu-24.04\\home\\bob\\repo\\lib.rs'],
    ['wsl_dollar', '\\\\wsl$\\Debian\\home\\bob\\repo\\lib.rs'],
    ['wsl_unc_fwd', '//wsl.localhost/Ubuntu-24.04/home/bob/repo/lib.rs'],
    ['wsl_file_uri', 'file://wsl.localhost/Ubuntu-24.04/home/bob/repo/lib.rs'],
    ['wsl_json_escaped', JSON.stringify({ p: '\\\\wsl.localhost\\Ubuntu-24.04\\home\\bob\\repo\\lib.rs' })],
  ];

  const results = {};
  for (const [label, raw] of samples) {
    const masked = label === 'wsl_json_escaped' ? m.maskValue(raw) : m.maskText(raw);
    results[label] = masked;
    for (const forbidden of ['alice', 'bob', 'secret-repo', 'Ubuntu-24.04', 'Debian', 'cdefghijklmnop12']) {
      assert.equal(masked.toLowerCase().includes(forbidden.toLowerCase()), false, `${label}: leaked "${forbidden}" in ${masked}`);
    }
    const aud = auditTrajectory({ text: masked });
    assert.equal(aud.hasCritical, false, `${label}: auditTrajectory flagged masked output as critical: ${JSON.stringify(aud.criticalWarnings)} -> ${masked}`);
  }

  // Verify OS style & prefixes are preserved
  assert.ok(results.win_verbatim.startsWith('\\\\?\\C:\\Users\\user_'), `verbatim prefix preserved: ${results.win_verbatim}`);
  assert.ok(results.win_file_uri.startsWith('file:///C:/Users/user_'), `win file URI preserved: ${results.win_file_uri}`);
  assert.ok(results.msys_var.startsWith('S=/c/Users/user_'), `MSYS2 VAR= preserved: ${results.msys_var}`);
  assert.ok(results.cygwin.startsWith('/cygdrive/c/Users/user_'), `Cygwin prefix preserved: ${results.cygwin}`);
  assert.ok(results.macos_file_uri.startsWith('file:///Users/user_'), `macOS file URI preserved: ${results.macos_file_uri}`);
  assert.ok(results.macos_private_users.startsWith('/private/Users/user_'), `macOS /private/Users preserved: ${results.macos_private_users}`);
  assert.ok(results.macos_var_folders.startsWith('/var/folders/tmp_'), `macOS /var/folders masked: ${results.macos_var_folders}`);
  assert.ok(results.wsl_unc_fwd.startsWith('//wsl.localhost/wsl_'), `WSL forward UNC preserved: ${results.wsl_unc_fwd}`);
  assert.ok(results.wsl_file_uri.startsWith('file://wsl.localhost/wsl_'), `WSL file URI preserved: ${results.wsl_file_uri}`);

  // Verify cross-style consistency: Windows C:\, MSYS2 /c/, Cygwin /cygdrive/c/, WSL /mnt/c/ share exact same user_<hex> and proj_<hex>
  const winUser = results.win_back.match(/user_[0-9a-f]+/)[0];
  const winProj = results.win_back.match(/proj_[0-9a-f]+/)[0];
  assert.ok(results.msys_var.includes(winUser), 'MSYS2 path reuses same user alias within trajectory');
  assert.ok(results.cygwin.includes(winUser) && results.cygwin.includes(winProj), 'Cygwin path reuses same user & proj alias');
  assert.ok(results.wsl_mnt.includes(winUser) && results.wsl_mnt.includes(winProj), 'WSL /mnt path reuses same user & proj alias');
  assert.ok(results.win_verbatim.includes(winUser) && results.win_verbatim.includes(winProj), 'Verbatim path reuses same user & proj alias');
  assert.ok(results.win_file_uri.includes(winUser) && results.win_file_uri.includes(winProj), 'file:///C:/ path reuses same user & proj alias');
});

// ── Test 19: Strict idempotency + auditTrajectory() alignment across all OSes ─
await test('19. Re-masking already-masked paths is strictly idempotent and auditTrajectory catches every unmasked OS path form', async () => {
  // 1. Idempotency: masking with masker1, then re-masking with fresh masker2 (both randomized and normalized) must be identical!
  const m1 = new TrajectoryMasker({
    mode: 'randomized',
    homeDir: 'C:\\Users\\alice',
    username: 'alice',
    workspace: 'C:\\Users\\alice\\work\\secret-repo',
  });
  const once = m1.maskValue({
    win: 'C:\\Users\\alice\\work\\secret-repo\\src\\a.js',
    winFwd: 'C:/Users/alice/work/secret-repo/src/a.js',
    msys: 'S=/c/Users/alice/.crunch-code/scratch/s1/log.txt',
    cygwin: '/cygdrive/c/Users/alice/work/secret-repo/a.js',
    tmpWin: 'C:\\Users\\alice\\AppData\\Local\\Temp\\build-1\\out.txt',
    macos: '/Users/alice/work/secret-repo/a.ts',
    macosTmp: '/private/var/folders/ab/cdefghijklmnop12/T/x.txt',
    linux: '/home/bob/work/app/index.js',
    wslUnc: '\\\\wsl.localhost\\Ubuntu-24.04\\home\\bob\\repo\\a.rs',
    wslFwd: '//wsl.localhost/Ubuntu-24.04/home/bob/repo/a.rs',
    fileUri: 'file:///C:/Users/alice/work/secret-repo/src/a.js',
  });

  const twice = remaskTrajectoryPaths(once, { mode: 'randomized' });
  assert.deepEqual(twice, once, 're-masking already-masked paths must be bit-for-bit idempotent');

  const mNorm = new TrajectoryMasker({ mode: 'normalized', noHostContext: true });
  const normOnce = mNorm.maskText('C:\\Users\\alice\\repo\\a.js /Users/bob/app /home/alice/x \\\\wsl.localhost\\Ubuntu\\home\\bob\\y');
  const normTwice = remaskTrajectoryPaths({ s: normOnce }, { mode: 'normalized' }).s;
  assert.equal(normTwice, normOnce, 'normalized mode must also be strictly idempotent');
  assert.equal(auditTrajectory({ s: normOnce }).hasCritical, false, 'normalized placeholders must not trigger false-positive audit warnings');

  // 2. auditTrajectory() MUST flag every unmasked OS home/WSL/macOS path form as critical raw_user_path
  const unmaskedCases = [
    'C:\\Users\\alice\\repo\\a.js',
    'C:/Users/alice/repo/a.js',
    '\\\\?\\C:\\Users\\alice\\repo\\a.js',
    'file:///C:/Users/alice/repo/a.js',
    'S=/c/Users/alice/.crunch-code/scratch/abc',
    '/cygdrive/c/Users/alice/repo/a.js',
    '/mnt/c/Users/alice/repo/a.js',
    '/Users/alice/repo/a.ts',
    '/private/Users/alice/repo/a.ts',
    '/home/bob/repo/a.py',
    '/var/folders/ab/cdefghijklmnop12/T/file',
    '/private/var/folders/ab/cdefghijklmnop12/T/file',
    '\\\\wsl.localhost\\Ubuntu-24.04\\home\\bob\\repo',
    '//wsl.localhost/Ubuntu-24.04/home/bob/repo',
    'file://wsl.localhost/Ubuntu-24.04/home/bob/repo',
  ];
  for (const sample of unmaskedCases) {
    const res = auditTrajectory({ content: sample });
    assert.equal(res.hasCritical, true, `auditTrajectory MUST detect unmasked path: ${sample}`);
    assert.ok(res.criticalWarnings.some((w) => w.kind === 'raw_user_path'), `expected raw_user_path for: ${sample}`);
  }
});

// ── Test 20: Legacy stored trace with /c/Users/... cleanly re-masked at export time ─
await test('20. Legacy stored trace with MSYS2 /c/Users/... is re-masked in memory on review & export (debug + training) without mutating JSONL or hiding secrets', async () => {
  const dataDir = makeTempDataDir('legacy-remask');
  writeOverrides(dataDir, [
    {
      match: { model_provider: 'ollama', model_name: 'qwen2.5-coder' },
      training_allowed: true,
      policy_basis: 'Approved local model for re-mask test',
      custom_agreement: makeValidAgreement('AGR-2026-REMASK'),
    },
  ]);

  const svc = createTrajectoryService({ dataDir });
  svc.updateSettings({ enabled: true, trainingExportEnabled: true });

  // Write a simulated previously-saved trace containing ALREADY-MASKED C:\Users\user_8ea257\...
  // PLUS a legacy unmasked MSYS2 path S=/c/Users/alice/.crunch-code/scratch/abc
  const legacyTraceId = 'traj_legacy_msys_001';
  const storedTrace = normalizeTrajectory({
    trajectory_id: legacyTraceId,
    sessionId: 'sess-legacy-msys',
    workspace: 'C:\\Users\\user_8ea257\\workspaces\\proj_18e40d',
    model: { provider: 'ollama', model: 'qwen2.5-coder' },
    dataDir,
    inputMessages: [{ role: 'user', content: 'Run script in C:\\Users\\user_8ea257\\workspaces\\proj_18e40d' }],
    events: [
      { type: 'tool.call', id: 'tc1', name: 'run_command', args: JSON.stringify({ cmd: 'S=/c/Users/alice/.crunch-code/scratch/abc/run.sh && cat /Users/bob/notes.txt' }) },
      { type: 'tool.result', id: 'tc1', ok: true, output: 'PATH=/usr/bin:/c/Users/alice/bin' },
      { type: 'text.delta', text: 'Completed.' },
    ],
  });

  await svc.storage.appendRecord(legacyTraceId, { record_type: 'complete', trajectory: storedTrace });
  const fileOnDiskBefore = fs.readFileSync(svc.storage.recordPath(legacyTraceId), 'utf8');

  // Direct raw audit sees the legacy unmasked path
  assert.equal(auditTrajectory(storedTrace).hasCritical, true);

  // 1. Debug review & export re-mask in memory, pass audit, keep user_8ea257 intact, and never touch disk file
  const dbgRev = svc.reviewExport({ exportMode: 'debug', format: 'debug_trace' });
  assert.equal(dbgRev.ok, true, `debug review should pass after re-mask: ${JSON.stringify(dbgRev.criticalWarnings)}`);
  assert.equal(dbgRev.matchedCount, 1);

  const dbgExp = svc.exportJsonl({ exportMode: 'debug', format: 'debug_trace' });
  assert.equal(dbgExp.ok, true);
  assert.equal(dbgExp.jsonl.includes('alice'), false, 'alice must be re-masked in debug export');
  assert.equal(dbgExp.jsonl.includes('bob'), false, 'bob must be re-masked in debug export');
  assert.ok(dbgExp.jsonl.includes('user_8ea257'), 'already-masked user_8ea257 must remain untouched (idempotent)');
  assert.ok(dbgExp.jsonl.includes('proj_18e40d'), 'already-masked proj_18e40d must remain untouched (idempotent)');
  assert.equal(validateExportLine(dbgExp.jsonl.trim(), 'debug_trace').ok, true);

  // 2. Training review & export behave identically and pass audit
  const trRev = svc.reviewExport({ exportMode: 'training', format: 'openai_messages' });
  assert.equal(trRev.ok, true);
  assert.equal(trRev.matchedCount, 1);

  const trExp = svc.exportJsonl({ exportMode: 'training', format: 'openai_messages' });
  assert.equal(trExp.ok, true);
  assert.equal(trExp.jsonl.includes('alice'), false, 'alice must be re-masked in training export');
  assert.equal(trExp.jsonl.includes('bob'), false, 'bob must be re-masked in training export');
  assert.ok(trExp.jsonl.includes('user_8ea257'));
  assert.equal(validateExportLine(trExp.jsonl.trim(), 'openai_messages').ok, true);

  // 3. Inspector getItem() also returns cleanly re-masked view without modifying stored JSONL
  const inspected = svc.getItem(legacyTraceId);
  assert.equal(inspected.audit.hasCritical, false);
  assert.equal(JSON.stringify(inspected.trajectory).includes('alice'), false);
  assert.equal(fs.readFileSync(svc.storage.recordPath(legacyTraceId), 'utf8'), fileOnDiskBefore, 'stored JSONL on disk must never be mutated');

  // 4. Security check: a legacy trace containing a leaked API key is STILL hard-blocked (paths-only re-mask never hides secrets!)
  const secretTraceId = 'traj_legacy_secret_002';
  const secretTrace = normalizeTrajectory({
    trajectory_id: secretTraceId,
    sessionId: 'sess-legacy-sec',
    workspace: 'C:\\Users\\user_8ea257\\workspaces\\proj_18e40d',
    model: { provider: 'ollama', model: 'qwen2.5-coder' },
    dataDir,
    inputMessages: [{ role: 'user', content: `S=/c/Users/alice/x key=${FAKE_ANTHROPIC}` }],
    events: [{ type: 'text.delta', text: 'Done' }],
  });
  await svc.storage.appendRecord(secretTraceId, { record_type: 'complete', trajectory: secretTrace });
  const blockedExp = svc.exportJsonl({ exportMode: 'debug', format: 'debug_trace' });
  assert.equal(blockedExp.ok, false);
  assert.equal(blockedExp.blocked, true);
  assert.equal(blockedExp.code, 'AUDIT_FAILED');
  assert.ok(blockedExp.criticalWarnings.some((w) => w.kind === 'anthropic_key'));
});

// ── Test 21: WSL 0-1 slash & file:/, escaped \n/\r/\t paths, Windows \new_dir preservation, and ... ellipsis ─
await test('21. Handles 0-1 slash WSL & file:/ URIs, escaped \\n/\\r/\\t POSIX paths, Windows \\new_dir intact, and ... ellipsis placeholders', async () => {
  const m = new TrajectoryMasker({
    mode: 'randomized',
    homeDir: 'C:\\Users\\alice',
    username: 'alice',
    workspace: 'C:\\Users\\alice\\work\\secret-repo',
  });

  // 1. WSL with 0 or 1 leading slash + file:/ single-slash URI
  const wslCases = [
    ['wsl_1slash', 'File /wsl.localhost/Ubuntu/home/alice/work/repo/app.py'],
    ['wsl_0slash', 'File wsl.localhost/Ubuntu/home/alice/work/repo/app.py'],
    ['wsl_box_drawing', '── wsl.localhost/Ubuntu/home/alice/work/repo/app.py'],
    ['wsl_file_1slash', '[app.py](file:/wsl.localhost/Ubuntu/home/alice/work/repo/app.py)'],
    ['wsl_dollar_0slash', 'Open wsl$/Debian/home/bob/work/repo/main.rs'],
  ];
  for (const [label, raw] of wslCases) {
    // Unmasked form MUST be detected by auditTrajectory()
    const rawAud = auditTrajectory({ text: raw });
    assert.equal(rawAud.hasCritical, true, `${label}: auditTrajectory must detect unmasked WSL form`);
    assert.ok(rawAud.criticalWarnings.some((w) => w.kind === 'raw_user_path'), `${label}: expected raw_user_path`);

    // Masked form MUST mask distro + user + repo and pass auditTrajectory()
    const masked = m.maskText(raw);
    for (const leak of ['alice', 'bob', 'Ubuntu', 'Debian']) {
      assert.equal(masked.toLowerCase().includes(leak.toLowerCase()), false, `${label}: leaked "${leak}" in ${masked}`);
    }
    const postAud = auditTrajectory({ text: masked });
    assert.equal(postAud.hasCritical, false, `${label}: masked form failed audit: ${JSON.stringify(postAud.criticalWarnings)} -> ${masked}`);
  }
  assert.ok(m.maskText('[app.py](file:/wsl.localhost/Ubuntu/home/alice/work/repo/app.py)').includes('file:/wsl.localhost/wsl_'), 'file:/ prefix preserved');
  assert.ok(m.maskText('File /wsl.localhost/Ubuntu/home/alice/work/repo/app.py').startsWith('File /wsl.localhost/wsl_'), '1-slash WSL prefix preserved');
  assert.ok(m.maskText('── wsl.localhost/Ubuntu/home/alice/work/repo/app.py').startsWith('── wsl.localhost/wsl_'), '0-slash WSL prefix preserved');

  // 2. Escaped literal \n, \r\n, \t before and between POSIX / MSYS2 / macOS / WSL paths
  const escapedInput = 'Command output:\\n/home/alice/work/repo/file.py\\n/home/alice/work/repo/file2.py\\r\\n/Users/bob/app/a.ts\\t/c/Users/alice/.crunch-code/scratch/s1/out.log\\n/mnt/c/Users/alice/work/secret-repo/x.js\\n/var/folders/ab/cdefghijklmnop12/T/tmp.txt';
  const escapedMasked = m.maskText(escapedInput);
  for (const leak of ['alice', 'bob', 'cdefghijklmnop12']) {
    assert.equal(escapedMasked.toLowerCase().includes(leak.toLowerCase()), false, `escaped path leaked "${leak}" in ${escapedMasked}`);
  }
  // Literal \n, \r\n, \t delimiters MUST remain intact
  assert.ok(escapedMasked.includes('output:\\n/home/user_'), `escaped \\n preserved: ${escapedMasked}`);
  assert.ok(escapedMasked.includes('file.py\\n/home/user_'), `between-path \\n preserved: ${escapedMasked}`);
  assert.ok(escapedMasked.includes('\\r\\n/Users/user_'), `escaped \\r\\n preserved: ${escapedMasked}`);
  assert.ok(escapedMasked.includes('\\t/c/Users/user_'), `escaped \\t preserved: ${escapedMasked}`);
  assert.ok(escapedMasked.includes('\\n/mnt/c/Users/user_'), `escaped \\n before /mnt preserved: ${escapedMasked}`);
  assert.ok(escapedMasked.includes('\\n/var/folders/tmp_'), `escaped \\n before /var/folders preserved: ${escapedMasked}`);
  assert.equal(auditTrajectory({ text: escapedMasked }).hasCritical, false, `escaped masked output must pass audit: ${escapedMasked}`);

  // Windows path containing \new_dir / \tmp / \repo MUST NOT be split by escaped-\n logic
  const winNewDir = m.maskText('C:\\Users\\alice\\work\\secret-repo\\new_dir\\temp_file\\readme.md');
  assert.ok(winNewDir.endsWith('\\new_dir\\temp_file\\readme.md'), `Windows \\new_dir must remain intact: ${winNewDir}`);
  assert.equal(winNewDir.toLowerCase().includes('alice'), false);
  assert.equal(auditTrajectory({ text: winNewDir }).hasCritical, false);

  // 3. Ellipsis (...) after already-masked or generic distro WSL placeholders MUST NOT false-positive,
  //    while real distro names with ellipsis (Ubuntu...) MUST still be detected & masked!
  const commentOk = '// WSL UNC \\\\\\\\wsl.localhost\\\\wsl_c6a37e... or //wsl.localhost/Distro...';
  assert.equal(auditTrajectory({ text: commentOk }).hasCritical, false, 'already-masked wsl_<hex>... and generic Distro... must not false-positive');
  const remaskedComment = remaskTrajectoryPaths({ text: commentOk }, { mode: 'randomized' }).text;
  assert.equal(remaskedComment, commentOk, 'already-masked wsl_<hex>... and Distro... must stay idempotent');

  const realDistroEllipsis = 'See //wsl.localhost/Ubuntu... and \\\\wsl.localhost\\Ubuntu-24.04...';
  assert.equal(auditTrajectory({ text: realDistroEllipsis }).hasCritical, true, 'real distro with ellipsis (Ubuntu...) MUST still trigger audit');
  const maskedRealEllipsis = m.maskText(realDistroEllipsis);
  assert.equal(maskedRealEllipsis.includes('Ubuntu'), false, `real distro with ellipsis must be masked: ${maskedRealEllipsis}`);
  assert.ok(maskedRealEllipsis.includes('wsl_') && maskedRealEllipsis.includes('...'));
  assert.equal(auditTrajectory({ text: maskedRealEllipsis }).hasCritical, false);

  // 4. Verbatim UNC WSL paths (\\?\UNC\wsl.localhost\... and //?/UNC/wsl.localhost/...),
  //    adjacent POSIX assignment without space (/tmp/x/SPEC2=/home/alice), and literal `/Users/... ` placeholder
  const uncWsl = '\\\\?\\UNC\\wsl.localhost\\Ubuntu\\home\\alice\\repo and //?/UNC/wsl.localhost/Ubuntu/home/alice/repo';
  assert.equal(auditTrajectory({ text: uncWsl }).hasCritical, true);
  const maskedUncWsl = m.maskText(uncWsl);
  assert.equal(maskedUncWsl.toLowerCase().includes('alice'), false, `verbatim UNC WSL leaked alice: ${maskedUncWsl}`);
  assert.equal(maskedUncWsl.includes('Ubuntu'), false, `verbatim UNC WSL leaked Ubuntu: ${maskedUncWsl}`);
  assert.equal(auditTrajectory({ text: maskedUncWsl }).hasCritical, false, `masked verbatim UNC WSL failed audit: ${maskedUncWsl}`);

  const noSpaceAssign = '/tmp/run/SPEC2=/home/alice/app';
  const maskedNoSpace = m.maskText(noSpaceAssign);
  assert.equal(maskedNoSpace.includes('alice'), false, `adjacent =/home/alice must be masked: ${maskedNoSpace}`);
  assert.equal(auditTrajectory({ text: maskedNoSpace }).hasCritical, false);

  assert.equal(auditTrajectory({ text: 'Example placeholder: /Users/... (ellipsis only)' }).hasCritical, false, 'literal /Users/... ellipsis placeholder must not false-positive');
});

// ── Test 22: maskValue() fail-closed past MAX_MASK_DEPTH (33+ levels) ───
await test('22. maskValue() fails closed past MAX_MASK_DEPTH: never leaks nested secrets or raw paths', async () => {
  const m = new TrajectoryMasker({
    mode: 'randomized',
    homeDir: 'C:\\Users\\alice',
    username: 'alice',
    workspace: 'C:\\Users\\alice\\work\\secret-repo',
  });

  // Build a 36-level deeply nested payload with secrets & raw paths beyond depth 32
  const deepLeaf = {
    api_key: FAKE_ANTHROPIC,
    secret_path: 'C:\\Users\\alice\\work\\secret-repo\\private.key',
    arr: [FAKE_OPENAI, '/home/bob/secret/file.txt'],
  };
  let nested = deepLeaf;
  for (let i = 0; i < MAX_MASK_DEPTH + 4; i++) {
    nested = { level: i, child: nested };
  }

  // Also test a string sitting exactly at depth MAX_MASK_DEPTH + 1 (33) + primitive types
  let deepStringObj = {
    token: 'deep_secret_token_99999',
    text: `Key ${FAKE_ANTHROPIC} at C:\\Users\\alice\\work\\secret-repo\\a.js`,
    count: 42,
    flag: true,
    empty: null,
    subObj: { leaked: FAKE_OPENAI },
    subArr: ['C:\\Users\\alice\\leak.txt'],
  };
  for (let i = 0; i < MAX_MASK_DEPTH; i++) {
    deepStringObj = { wrap: deepStringObj };
  }

  const maskedNested = m.maskValue(nested);
  const serNested = JSON.stringify(maskedNested);
  assert.ok(serNested.includes(REDACTED_MAX_DEPTH), 'deeply nested object/array past MAX_MASK_DEPTH must be replaced with REDACTED_MAX_DEPTH');
  for (const leak of [FAKE_ANTHROPIC, FAKE_OPENAI, 'alice', 'bob', 'secret-repo']) {
    assert.equal(serNested.toLowerCase().includes(leak.toLowerCase()), false, `deeply nested payload leaked "${leak}"`);
  }
  assert.equal(auditTrajectory(maskedNested).hasCritical, false);

  const maskedStr = m.maskValue(deepStringObj);
  const serStr = JSON.stringify(maskedStr);
  for (const leak of [FAKE_ANTHROPIC, FAKE_OPENAI, 'deep_secret_token_99999', 'alice', 'secret-repo']) {
    assert.equal(serStr.toLowerCase().includes(leak.toLowerCase()), false, `depth-boundary string/object leaked "${leak}"`);
  }
  // Traverse down to depth 32 -> keys inside are evaluated at depth 33 (MAX_MASK_DEPTH + 1)
  let cur = maskedStr;
  for (let i = 0; i < MAX_MASK_DEPTH; i++) cur = cur.wrap;
  assert.equal(cur.count, 42, 'number primitive preserved at depth > MAX_MASK_DEPTH');
  assert.equal(cur.flag, true, 'boolean primitive preserved at depth > MAX_MASK_DEPTH');
  assert.equal(cur.empty, null, 'null preserved at depth > MAX_MASK_DEPTH');
  assert.match(cur.token, /^<SECRET_ENV_\d+>$/, 'secret-named string at depth 33 still masked');
  assert.equal(cur.subObj, REDACTED_MAX_DEPTH, 'object at depth 33 replaced with REDACTED_MAX_DEPTH');
  assert.equal(cur.subArr, REDACTED_MAX_DEPTH, 'array at depth 33 replaced with REDACTED_MAX_DEPTH');
  assert.equal(auditTrajectory(maskedStr).hasCritical, false);
});

// ── Test 23: Collector event cap & stale _active capture pruning ────────
await test('23. Collector caps runaway turn events with single truncation marker and prunes stale/excess _active captures', async () => {
  const dataDir = makeTempDataDir('collector-caps');
  const storage = new TrajectoryStorage({ dataDir });
  storage.updateConfig({ enabled: true });

  assert.equal(MAX_EVENTS_PER_TURN, 10000);

  // 1. Event cap: configure low cap (5) in test to verify single truncation marker & stop accumulating
  const collector = new TrajectoryCollector({
    storage,
    dataDirs: [dataDir],
    maxEventsPerTurn: 5,
    maxActiveCaptures: 3,
    staleCaptureMs: 5000,
  });

  const cid = collector.startCapture({
    sessionId: 'sess-runaway',
    workspace: '/home/dev/app',
    model: { provider: 'mock', model: 'mock-agent' },
  });
  for (let i = 0; i < 20; i++) {
    collector.recordEvent(cid, { type: 'text.delta', text: `chunk-${i} ` });
  }
  const activeCap = collector._active.get(cid);
  assert.equal(activeCap.eventsTruncated, true);
  assert.equal(activeCap.events.length, 6, '5 normal events + exactly 1 truncation marker');
  assert.equal(activeCap.events[5].type, 'trace.truncated');
  assert.equal(activeCap.events[5].truncated, true);
  assert.equal(activeCap.droppedEventsCount, 15);

  collector.finishCapture(cid, {});
  await collector.flush();
  const saved = storage.get(cid);
  assert.ok(saved, 'truncated turn still saves cleanly');
  assert.ok(saved.messages.some((msg) => msg.role === 'assistant' && msg.content && msg.content.includes('chunk-4')));
  assert.equal(JSON.stringify(saved).includes('chunk-19'), false, 'events past cap must not accumulate');

  // 2. Stale _active pruning (abandoned captures whose finishCapture was never called)
  const staleId = collector.startCapture({
    sessionId: 'sess-stale',
    workspace: '/home/dev/app',
    model: { provider: 'mock', model: 'mock-agent' },
    startedAt: Date.now() - 60000, // 60s old > staleCaptureMs (5s)
  });
  assert.equal(collector._active.has(staleId), true);
  // Starting a fresh capture prunes the stale one
  const fresh1 = collector.startCapture({ sessionId: 'sess-f1', workspace: '/home/dev/app', model: { provider: 'mock', model: 'mock-agent' } });
  assert.equal(collector._active.has(staleId), false, 'stale abandoned capture pruned on new startCapture');
  assert.equal(collector._active.has(fresh1), true);

  // 3. Hard cap on _active size (maxActiveCaptures = 3)
  const fresh2 = collector.startCapture({ sessionId: 'sess-f2', workspace: '/home/dev/app', model: { provider: 'mock', model: 'mock-agent' } });
  const fresh3 = collector.startCapture({ sessionId: 'sess-f3', workspace: '/home/dev/app', model: { provider: 'mock', model: 'mock-agent' } });
  const fresh4 = collector.startCapture({ sessionId: 'sess-f4', workspace: '/home/dev/app', model: { provider: 'mock', model: 'mock-agent' } });
  assert.ok(collector._active.size <= 3, `_active size must stay <= maxActiveCaptures (got ${collector._active.size})`);
  assert.equal(collector._active.has(fresh4), true);
  for (const id of [fresh1, fresh2, fresh3, fresh4]) collector.finishCapture(id, {});
  await collector.flush();
});

// ── Test 24: Windows renameSync retry & safe fallback in storage ────────
await test('24. atomicWriteFileSync retries transient Windows EPERM/EBUSY renames and falls back safely without leaving .tmp files', async () => {
  const dir = makeTempDataDir('atomic-write');
  const target1 = path.join(dir, 'config-retry.json');

  // Case A: 2 transient EPERM failures then rename succeeds on 3rd attempt
  let failLeft = 2;
  const retryFs = {
    writeFileSync: (...args) => fs.writeFileSync(...args),
    rmSync: (...args) => fs.rmSync(...args),
    renameSync: (src, dst) => {
      if (failLeft > 0) {
        failLeft--;
        const e = new Error('EPERM: operation not permitted');
        e.code = 'EPERM';
        throw e;
      }
      return fs.renameSync(src, dst);
    },
  };
  const r1 = atomicWriteFileSync(target1, '{"ok":1}', { fsImpl: retryFs, maxRetries: 4, retryDelayMs: 1 });
  assert.equal(r1.fallback, false);
  assert.equal(r1.attempts, 3);
  assert.equal(fs.readFileSync(target1, 'utf8'), '{"ok":1}');

  // Case B: Persistent EBUSY on every rename -> safe direct-write fallback & cleans up .tmp file
  const target2 = path.join(dir, 'config-fallback.json');
  const busyFs = {
    writeFileSync: (...args) => fs.writeFileSync(...args),
    rmSync: (...args) => fs.rmSync(...args),
    renameSync: () => {
      const e = new Error('EBUSY: resource busy or locked');
      e.code = 'EBUSY';
      throw e;
    },
  };
  const r2 = atomicWriteFileSync(target2, '{"ok":2}', { fsImpl: busyFs, maxRetries: 2, retryDelayMs: 1 });
  assert.equal(r2.fallback, true);
  assert.equal(r2.lastCode, 'EBUSY');
  assert.equal(fs.readFileSync(target2, 'utf8'), '{"ok":2}');

  // Verify zero leftover .tmp files
  const leftovers = fs.readdirSync(dir).filter((f) => f.endsWith('.tmp'));
  assert.equal(leftovers.length, 0, `no leftover .tmp files expected, found: ${leftovers.join(', ')}`);

  // Case C: Real TrajectoryStorage.updateConfig() round-trip persists cleanly
  const storage = new TrajectoryStorage({ dataDir: dir });
  storage.updateConfig({ enabled: true, maxSizeMb: 250, retentionDays: 30 });
  const reloaded = new TrajectoryStorage({ dataDir: dir });
  assert.equal(reloaded.config.enabled, true);
  assert.equal(reloaded.config.maxSizeMb, 250);
  assert.equal(reloaded.config.retentionDays, 30);
});

// Clean up temporary test folder
fs.rmSync(baseTmp, { recursive: true, force: true });

console.log(`\ntrajectory-test: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
