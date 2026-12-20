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
  formatTrajectoryRecords,
  repairLegacyHistory,
  TRAINING_EXPORT_FORMATS,
} from '../server/trajectory/exporter.js';
import { ownLoopToolDefs, harnessToolDefs } from '../server/trajectory/turn-tools.js';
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

  // Linux CI: os.tmpdir() is /tmp. The shared temp folder gives the same result as above and is not masked twice
  for (const tempDir of ['/tmp', '/tmp/', '/var/tmp']) {
    const lin = new TrajectoryMasker({ mode: 'randomized', homeDir: '/home/kujira', username: 'kujira', tempDir });
    const tmp = lin.maskText('Tmp: /tmp/build-999/out.log');
    const varTmp = lin.maskText('Tmp: /var/tmp/build-999/out.log');
    assert.match(tmp, /^Tmp: \/tmp\/tmp_[0-9a-f]+\/out\.log$/, `tempDir ${tempDir}`);
    assert.match(varTmp, /^Tmp: \/var\/tmp\/tmp_[0-9a-f]+\/out\.log$/, `tempDir ${tempDir}`);
    assert.equal(lin.maskText(tmp), tmp, `masking again keeps it (tempDir ${tempDir})`);
    assert.equal(lin.maskText(varTmp), varTmp, `masking again keeps it (tempDir ${tempDir})`);
  }
  // a run's own temp folder under /tmp is still a root: its name goes, the hierarchy under it stays
  const own = new TrajectoryMasker({ mode: 'randomized', homeDir: '/home/kujira', username: 'kujira', tempDir: '/tmp/run-kujira-1' });
  const ownTmp = own.maskText('Tmp: /tmp/run-kujira-1/build/out.log');
  assert.match(ownTmp, /^Tmp: \/tmp\/tmp_[0-9a-f]+\/build\/out\.log$/);
  assert.equal(own.maskText(ownTmp), ownTmp);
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

await test('21a. Legacy WSL home paths and escaped UNC paths share aliases and survive repeated masking', async () => {
  const tail = 'SampleOS/home/exampleperson/sampleapp/src/file.js';
  const legacy = '////////wsl/' + tail;
  const inputs = [
    legacy, '/wsl/' + tail, '//wsl/' + tail, 'file:////wsl/' + tail,
    'file://wsl.localhost/' + tail, '//wsl$/' + tail, '/home/exampleperson/sampleapp/src/file.js',
    '//wsl/SampleOS/mnt/c/Users/exampleperson/sampleapp/src/file.js',
    '//wsl/SampleOS/home\\exampleperson\\sampleapp\\src\\file.js',
    '//wsl.localhost/SampleOS\\home/exampleperson\\work\\sampleapp\\src\\file.js',
    'file://wsl$/SampleOS/home/exampleperson/work/sampleapp/src/file.js',
    '/cygdrive/c/Users/exampleperson/sampleapp/src/file.js', '/private/Users/exampleperson/sampleapp/src/file.js',
    legacy.replaceAll('/', '\\/'),
  ];
  for (const width of [1, 2, 4, 8]) {
    const sep = '\\'.repeat(width);
    const unc = sep.repeat(2) + 'wsl.localhost' + sep + tail.replaceAll('/', sep);
    const verbatim = [sep.repeat(2) + '?', 'UNC', 'wsl$', ...tail.split('/')].join(sep);
    inputs.push(unc, verbatim, ['C:', 'Users', 'exampleperson', 'sampleapp', 'src', 'file.js'].join(sep));
    const masked = new TrajectoryMasker({ noHostContext: true, mode: 'normalized' }).maskText(unc);
    assert.equal(masked, [sep.repeat(2) + 'wsl.localhost', 'distro', 'home', 'user', 'project', 'src', 'file.js'].join(sep));
    const shortName = ['C:', 'Users', 'n', 'work', 'sampleapp', 'new_dir', 'file.js'].join(sep);
    assert.equal(remaskTrajectoryPaths({ path: shortName }, { mode: 'normalized' }).path,
      ['C:', 'Users', 'user', 'work', 'project', 'new_dir', 'file.js'].join(sep));
  }
  for (const text of inputs) {
    assert.ok(auditTrajectory({ text }).criticalWarnings.some(w => w.kind === 'raw_user_path'));
  }
  const ordinary = 'wsl --list | wsl.exe -d SampleOS | wsl/docs/install | /wsl/guide | /docs/wsl/example | exampleperson';
  const original = {
    inputs, ordinary,
    text: 'first\\n' + legacy + '\\r\\n' + legacy + '\\t/Users/exampleperson/sampleapp/src/file.js',
    json: JSON.stringify({ args: JSON.stringify({ cwd: legacy }) }),
  };
  const once = remaskTrajectoryPaths(original);
  assert.equal(once.ordinary, ordinary);
  const match = once.inputs[0].match(/^\/{8}wsl\/(wsl_[a-f0-9]+)\/home\/(user_[a-f0-9]+)\/(proj_[a-f0-9]+)\/src\/file\.js$/);
  assert.ok(match);
  for (const text of once.inputs) {
    assert.doesNotMatch(text, /SampleOS|exampleperson|sampleapp/i);
    assert.ok(text.includes(match[2]) && text.includes(match[3]) && text.endsWith('file.js'));
    if (/wsl/i.test(text)) assert.ok(text.includes(match[1]));
  }
  assert.equal(once.text, 'first\\n' + once.inputs[0] + '\\r\\n' + once.inputs[0] + '\\t/Users/' + match[2] + '/' + match[3] + '/src/file.js');
  assert.equal(JSON.parse(JSON.parse(once.json).args).cwd, once.inputs[0]);
  assert.deepEqual(remaskTrajectoryPaths(once), once);
  assert.equal(auditTrajectory(once).hasCritical, false);
  const partial = '//wsl/wsl_abc123/home/exampleperson/work/proj_123abc/file.js';
  const repaired = remaskTrajectoryPaths({ text: partial });
  assert.match(repaired.text, /^\/\/wsl\/wsl_abc123\/home\/user_[a-f0-9]+\/work\/proj_123abc\/file\.js$/);
  assert.deepEqual(remaskTrajectoryPaths(repaired), repaired);

  const win = 'C:\\Users\\exampleperson\\work\\sampleapp\\src\\file.js';
  const adjacent = legacy + '\\r\\nnext line\\n' + win + '\\t' + win;
  const normalized = remaskTrajectoryPaths({ text: adjacent }, { mode: 'normalized' });
  const winAlias = 'C:\\Users\\user\\work\\project\\src\\file.js';
  assert.equal(normalized.text, '////////wsl/distro/home/user/project/src/file.js\\r\\nnext line\\n' + winAlias + '\\t' + winAlias);
  for (const mode of ['normalized', 'relative']) {
    const masked = remaskTrajectoryPaths({
      text: adjacent,
      posix: '/home/exampleperson/work/sampleapp/src/file.js',
      mixed: '//wsl.localhost/SampleOS/home\\exampleperson/work/sampleapp/src/file.js',
      uri: 'file://wsl$/' + tail + '\\n' + win,
    }, { mode });
    assert.doesNotMatch(JSON.stringify(masked), /SampleOS|exampleperson|sampleapp/i);
    assert.ok(masked.uri.includes('file://wsl$/distro/home/user/project/src/file.js\\n'));
    assert.equal(auditTrajectory(masked).hasCritical, false);
    assert.deepEqual(remaskTrajectoryPaths(masked, { mode }), masked);
    const capture = new TrajectoryMasker({ mode, homeDir: '/home/exampleperson', noHostContext: true });
    assert.doesNotMatch(capture.maskText(legacy), /SampleOS|exampleperson|sampleapp/i);
  }
});

await test('21b. Review and all six export formats repair legacy WSL paths in memory and still block leaks', async () => {
  const overrides = [{
    match: { model_provider: 'ollama', model_name: 'qwen2.5-coder' },
    training_allowed: true, policy_basis: 'Synthetic export test', custom_agreement: makeValidAgreement(),
  }];
  const legacy = '//////wsl/SampleOS/home/exampleperson/work/sampleapp/src/file.js';
  for (const format of ['debug_trace', ...TRAINING_EXPORT_FORMATS]) {
    const options = { format, overrides, trainingExportEnabled: true };
    const trace = normalizeTrajectory({
      sessionId: 's-legacy-wsl', agent_role: format === 'gm_only' ? 'gm' : 'worker', overrides,
      model: { provider: 'ollama', model: 'qwen2.5-coder' },
      inputMessages: [{ role: 'user', content: 'Check ' + legacy + ' and ' + legacy }],
      events: [{ type: 'text.delta', text: 'Done.' }],
    });
    const before = JSON.stringify(trace);
    const review = reviewExport([trace], options);
    const result = exportJsonl([trace], options);
    assert.equal(review.criticalCount, 0, format);
    assert.equal(review.matchedCount, 1, format);
    assert.equal(result.ok, true, format);
    assert.equal(result.lineCount, 1, format);
    assert.equal(validateExportLine(result.jsonl, format).ok, true, format);
    for (const record of [review.samples[0], JSON.parse(result.jsonl)]) {
      assert.equal(auditTrajectory(record).hasCritical, false);
      assert.doesNotMatch(JSON.stringify(record), /SampleOS|exampleperson|sampleapp/i);
      const content = (record.messages || record.context_messages)[0].content;
      assert.match(content, /^Check (\/{6}wsl\/wsl_[a-f0-9]+\/home\/user_[a-f0-9]+\/work\/proj_[a-f0-9]+\/src\/file\.js) and \1$/);
    }
    assert.equal(JSON.stringify(trace), before);
    for (const [content, remaskPaths, kind] of [
      [legacy, false, 'raw_user_path'],
      ['\\\\wsl$\\wsl_abc123\\home\\exampleperson\\sampleapp', false, 'raw_user_path'],
      ['//wsl/SampleOS/home/user_abc123/proj_abcdef', false, 'raw_user_path'],
      ['prefix/home/exampleperson/sampleapp', true, 'raw_user_path'],
      [legacy.replace('sampleapp', FAKE_ANTHROPIC), true, 'anthropic_key'],
    ]) {
      const unsafe = { ...trace, messages: [{ role: 'user', content }, ...trace.messages.slice(1)] };
      const opts = { ...options, remaskPaths };
      const blocked = exportJsonl([unsafe], opts);
      const refused = reviewExport([unsafe], opts);
      assert.equal(refused.blocked, true, format);
      assert.equal(refused.samples.length, 0, 'blocked previews must not expose unmasked content');
      assert.equal(blocked.code, 'AUDIT_FAILED', format);
      assert.equal(blocked.jsonl, '');
      assert.ok(blocked.criticalWarnings.some(w => w.kind === kind && w.severity === 'critical'));
    }
  }
});

await test('21c. A forward WSL path preserves following text escapes, color codes and relative paths', async () => {
  for (const mode of ['randomized', 'normalized', 'relative']) {
    const masker = new TrajectoryMasker({ noHostContext: true, mode });
    for (const prefix of ['//wsl.localhost/', 'file://wsl$/', '/////wsl/']) {
      const path = prefix + 'SampleOS/home/exampleperson/work/sampleapp/src/run.js';
      const alias = masker.maskPath(path);
      assert.doesNotMatch(alias, /SampleOS|exampleperson|sampleapp/i);
      for (const suffix of [
        '\\nlib/a.js', '\\tsrc/file', '\\rdocs/guide', '\\r\\nlib/app', '\\u0026arg=1', '\\n./rel', '\\t../app', '\\bnotes/txt', '\\"',
        '\\x1b[0mnext', '\\033[31mnext', '\\e[0mnext', '\\x1B[1;32mnext\\e[0m', '\\\\x1b[0mnext/lib.js',
      ]) {
        const text = 'before ' + path + suffix + ' after';
        const expected = 'before ' + alias + suffix + ' after';
        assert.equal(masker.maskText(text), expected);
        assert.equal(remaskTrajectoryPaths({ text: expected }, { mode }).text, expected);
      }
      const home = prefix + 'SampleOS/home/exampleperson';
      for (const folder of ['env', 'e', '0', '033data', 'x1bfiles', 'e[0folder']) {
        const mixed = home + '\\' + folder + '\\src\\file.js';
        const masked = masker.maskText(mixed);
        assert.equal(masked, masker.maskPath(mixed));
        assert.ok(!masked.split(/[\\/]/).includes(folder));
      }
      for (const color of ['\\x1b[0m', '\\033[31m', '\\e[0m']) {
        const mixed = home + '/work\\repo';
        assert.equal(masker.maskText(mixed + color + 'next'), masker.maskPath(mixed) + color + 'next');
        for (const next of [
          '/home/otherperson/work/otherapp/a.js', 'D:\\Users\\otherperson\\work\\otherapp\\a.js',
          'file:///home/otherperson/work/otherapp/a.js', '/////wsl/OtherOS/home/otherperson/work/otherapp/a.js',
        ]) {
          const text = alias + color + next;
          assert.ok(auditTrajectory({ text }).criticalWarnings.some(w => w.kind === 'raw_user_path'));
          const masked = masker.maskText(text);
          assert.equal(masked, alias + color + masker.maskPath(next));
          assert.doesNotMatch(masked, /OtherOS|otherperson|otherapp/i);
          assert.equal(remaskTrajectoryPaths({ text: masked }, { mode }).text, masked);
        }
      }
      for (const suffix of ['\\nplain\\tmore', '\\r\\nnext', '\\n.\\doc', '\\t..\\lib', '\\titem\\u0026more']) {
        assert.equal(masker.maskText(home + suffix), masker.maskPath(home) + suffix);
      }
      for (const tail of ['\\repo\\src', '/work\\repo\\src\\file.js', '\\\\newapp\\\\src', '\\work\\taskapp\\src', '\\work\\repo']) {
        const mixed = home + tail;
        const masked = masker.maskPath(mixed);
        assert.doesNotMatch(masked, /SampleOS|exampleperson|repo|newapp|taskapp/i);
        for (const suffix of ['', '\\nlib/a.js', '\\tsrc/file', '\\rdocs/guide', '\\r\\nlib/app', '\\u0026arg=1']) {
          const text = 'before ' + mixed + suffix + ' after';
          assert.equal(masker.maskText(text), 'before ' + masked + suffix + ' after');
          const repaired = remaskTrajectoryPaths({ text }, { mode });
          assert.doesNotMatch(repaired.text, /SampleOS|exampleperson|repo|newapp|taskapp/i);
          assert.ok(repaired.text.endsWith(suffix + ' after'));
          assert.deepEqual(remaskTrajectoryPaths(repaired, { mode }), repaired);
        }
      }
    }
  }
});

await test('21d. Capture a complete known WSL root with whitespace and quotes before matching generic paths', async () => {
  const workspace = "//wsl.localhost/SampleOS/home/exampleperson/work/Example's Archive";
  const unc = workspace.replaceAll('/', '\\');
  const service = createTrajectoryService({ dataDir: makeTempDataDir('wsl-capture') });
  for (const mode of ['randomized', 'normalized', 'relative']) {
    const masker = new TrajectoryMasker({ noHostContext: true, mode, workspace, username: 'exampleperson' });
    for (const root of [workspace, unc, unc.replaceAll('\\', '\\\\'), 'file:' + workspace, workspace.replace('wsl.localhost', 'wsl$')]) {
      const file = root + (root.startsWith('\\\\\\\\') ? '\\\\' : root.startsWith('\\') ? '\\' : '/') + 'file.js';
      for (const quote of ['"', "'", '\\"', '']) {
        const text = 'run ' + quote + file + quote + ' now';
        const input = { environment: { workspace }, text };
        const captured = masker.maskTrajectory(input);
        assert.equal(captured.ok, true);
        assert.doesNotMatch(JSON.stringify(captured.masked), /SampleOS|exampleperson|Example's|Archive/i);
        assert.equal(captured.masked.text, 'run ' + quote + masker.maskPath(file) + quote + ' now');
        assert.deepEqual(remaskTrajectoryPaths(captured.masked, { mode }), captured.masked);
        const repaired = remaskTrajectoryPaths(input, { mode });
        assert.doesNotMatch(JSON.stringify(repaired), /SampleOS|exampleperson|Example's|Archive/i);
        assert.ok(repaired.text.startsWith('run ' + quote) && repaired.text.endsWith('file.js' + quote + ' now'));
        assert.deepEqual(remaskTrajectoryPaths(repaired, { mode }), repaired);
        assert.equal(input.text, text);
      }
    }

    const quotedRoot = workspace.replace("Example's Archive", 'Example "Demo" Archive');
    const quoted = new TrajectoryMasker({ noHostContext: true, mode, workspace: quotedRoot });
    for (const suffix of ['.', '!', '/file.js\\nlib/a.js']) {
      const input = { environment: { workspace: quotedRoot }, text: 'see ' + quotedRoot.replaceAll('"', '\\"') + suffix };
      const captured = quoted.maskTrajectory(input);
      assert.equal(captured.ok, true);
      assert.equal(captured.masked.text, 'see ' + quoted.maskPath(quotedRoot) + suffix);
      const repaired = remaskTrajectoryPaths(input, { mode });
      assert.doesNotMatch(repaired.text, /Example|Demo|Archive|SampleOS/i);
      assert.ok(repaired.text.endsWith(suffix));
      assert.deepEqual(remaskTrajectoryPaths(repaired, { mode }), repaired);
    }

    // Exercise both collector writes without probing a network share for a license.
    service.updateSettings({ enabled: true, pathMaskMode: mode });
    const id = service.collector.captureCompletedTurn({
      sessionId: 'wsl-capture', worktree: workspace, username: 'exampleperson',
      homeDir: '', hostname: '', tempDir: '', model: { provider: 'mock', model: 'mock-agent' },
      inputMessages: [{ role: 'user', content: 'open "' + workspace + '/file.js" now' }],
      events: [{ type: 'text.delta', text: 'checked "' + unc + '\\file.js" now' }],
    });
    assert.ok(id);
    await service.collector.flush();
    const stored = fs.readFileSync(service.storage.recordPath(id), 'utf8');
    assert.ok(!/SampleOS|exampleperson|Example's|Archive/i.test(stored));
    const rows = stored.trim().split('\n').map(line => JSON.parse(line));
    assert.equal(rows[0].record_type, 'start');
    assert.equal(rows.at(-1).record_type, 'complete');
    const view = service.getItem(id);
    assert.equal(view.audit.hasCritical, false);
    assert.deepEqual(view.trajectory, rows.at(-1).trajectory);
    assert.ok(view.trajectory.messages.some(m => /^open ".+file\.js" now$/.test(m.content)));
    assert.ok(view.trajectory.messages.some(m => /^checked ".+file\.js" now$/.test(m.content)));
  }
});

await test('21e. Preserve document links but reject ambiguous home URLs on every host', async () => {
  const ordinary = [
    'docs/wsl/setup/home/readme.md', 'see docs/home/index.md now',
    'https://example.com/home/start.md', 'http://example.com:8080/help/Users/guide.html',
    'https://example.com/docs/wsl/setup/home/readme.md',
    'see docs/wsl/setup/home/readme.md.', 'intro\nhttps://example.com/home/start.md\r\nend',
    'see docs/wsl/setup/home/readme.md\u3002', 'see https://example.com/home/start.md!',
    'intro\\ndocs/wsl/setup/home/readme.md\\nnext', 'intro\\nhttps://example.com/home/start.md\\nnext',
  ];
  const opts = { format: 'debug_trace', overrides: [] };
  const trace = content => ({ trajectory_id: 'traj_refs', messages: [{ role: 'user', content }] });
  for (const text of ordinary) {
    const t = trace(text);
    assert.deepEqual(remaskTrajectoryPaths(t), t);
    assert.equal(auditTrajectory(t).hasCritical, false);
    const result = exportJsonl([t], opts);
    assert.equal(result.ok, true);
    assert.equal(JSON.parse(result.jsonl).messages[0].content, text);
  }
  for (const origin of ['http://localhost:8080', 'http://127.0.0.1', 'https://192.0.2.1', 'http://[::1]', 'https://example.com']) {
    for (const route of ['/home/start', '/Users/exampleperson', '/docs/home/exampleperson/?q=1']) {
      const t = trace(origin + route);
      assert.ok(auditTrajectory(t).criticalWarnings.some(w => w.kind === 'raw_user_path'));
      const review = reviewExport([t], opts);
      assert.ok(review.blocked && review.samples.length === 0);
      const result = exportJsonl([t], opts);
      assert.equal(result.code, 'AUDIT_FAILED');
      assert.equal(result.jsonl, '');
    }
  }
  for (const raw of [
    '/home/exampleperson/readme.md', '/wsl/SampleOS/home/readme.md',
    'docs/wsl/SampleOS/home/exampleperson/private', 'prefix/home/exampleperson/sampleapp',
    'https://example.com/open?path=/home/exampleperson/sampleapp', 'https://example.com//home/exampleperson',
    'https://example.com/open?path=/home/exampleperson&next=1', 'https://example.com/#path=/Users/exampleperson?x',
    'https://example.com/open?path=/home/exampleperson.', 'https://example.com/open?path=\\/home\\/exampleperson!',
    'prefix/home/exampleperson.', 'prefix/home/exampleperson\u3002', 'text C:\\Users\\exampleperson.',
    'https://example.com/private/Users/exampleperson', 'https://example.com/home/exampleperson\\sampleapp',
    'https://example.com/home/exampleperson\\repo', 'https://example.com/home/exampleperson\\u002Fapp',
    'https://example.com/docs/wsl/setup/home/readme.md?path=/home/exampleperson',
    'https://example.com/home/exampleperson/work/sampleapp', 'https://example.com/C:/Users/exampleperson/work',
    'https://example.com/doc#file=//wsl$/SampleOS/home/exampleperson/file',
  ]) {
    const t = trace(ordinary[0] + ' ' + raw);
    const result = exportJsonl([t], { ...opts, remaskPaths: false });
    assert.equal(result.code, 'AUDIT_FAILED');
    assert.ok(result.criticalWarnings.some(w => w.kind === 'raw_user_path'));
    assert.equal(result.jsonl, '');
    const repaired = exportJsonl([t], opts);
    assert.ok(repaired.blocked || (repaired.lineCount === 1 && !/exampleperson|SampleOS/.test(repaired.jsonl)));
  }
});

await test('21f. Embedded JSON-escaped home separators are audited, remasked and preserved across passes', async () => {
  const check = (text, ending) => {
    assert.equal(auditTrajectory({ text }).hasCritical, true);
    for (const mode of ['randomized', 'normalized', 'relative']) {
      const masked = remaskTrajectoryPaths({ text }, { mode });
      assert.doesNotMatch(masked.text, /exampleperson|sampleapp/i);
      assert.ok(masked.text.startsWith('start ') && masked.text.endsWith(ending));
      assert.equal(auditTrajectory(masked).hasCritical, false);
      assert.deepEqual(remaskTrajectoryPaths(masked, { mode }), masked);
    }
  };
  for (const root of ['/home', '/private/Users', '/Users', '/mnt/c/Users', '/cygdrive/c/Users', '/c/Users', 'C:/Users']) {
    for (const sep of ['\\/', '\\\\/', '\\u002f', '\\u002F', ...(root.startsWith('C:') ? ['\\u005c'] : [])]) {
      const text = 'start ' + (root + '/exampleperson/work/sampleapp/file.js').replaceAll('/', sep) + ' end';
      check(text, sep + 'file.js end');
    }
  }
  check('start /home\\/exampleperson/work\\u002fsampleapp/file.js end', '/file.js end');
  check('start /mnt/c/Users\\u002Fexampleperson\\/work/sampleapp/file.js end', '/file.js end');
  check('start C:\\u005cUsers/exampleperson/work\\/sampleapp/file.js end', '\\u005cfile.js end');
});

await test('21g. Inspector and export agree on pre-mask credentials and do not return unsafe values', async () => {
  const service = createTrajectoryService({ dataDir: makeTempDataDir('inspect-remask') });
  for (const mode of ['randomized', 'normalized', 'relative']) {
    service.updateSettings({ pathMaskMode: mode });
    for (const content of [
      '/home/exampleperson/work/' + FAKE_GH + '/index.js',
      '//wsl$/SampleOS/home/' + FAKE_GH + '/work/sampleapp',
      'check "prefix/home/exampleperson/work/' + FAKE_GH + '/index.js" now',
      'before ' + FAKE_GH + ' after',
      'prefix/home/exampleperson/private',
    ]) {
      const t = { trajectory_id: 'traj_inspect', messages: [{ role: 'user', content }] };
      const before = JSON.stringify(t);
      service.storage.get = () => t;
      const view = service.getItem(t.trajectory_id);
      const opts = { format: 'debug_trace', overrides: [], pathMaskMode: mode };
      const review = reviewExport([t], opts);
      const result = exportJsonl([t], opts);
      assert.equal(view.audit.hasCritical, true);
      assert.equal(view.audit.criticalWarnings[0].kind, review.criticalWarnings[0].kind);
      assert.equal(view.audit.criticalWarnings[0].kind, result.criticalWarnings[0].kind);
      assert.ok(!JSON.stringify(view).includes(FAKE_GH));
      if (content.startsWith('before ')) {
        const safeText = view.trajectory.messages[0].content;
        assert.ok(safeText.startsWith('before ') && safeText.endsWith(' after'));
      }
      assert.doesNotMatch(JSON.stringify(view), /exampleperson|sampleapp|SampleOS/i);
      assert.equal(result.jsonl, '');
      assert.equal(JSON.stringify(t), before);
    }
  }
  service.storage.get = () => ({ trajectory_id: FAKE_GH, text: 'prefix/home/exampleperson/private' });
  const refused = service.getItem(FAKE_GH);
  assert.ok(refused.audit.hasCritical && !JSON.stringify(refused).includes(FAKE_GH));
});

await test('21h. Relative capture with a registered home also masks the project and retains the file', async () => {
  for (const homeDir of ['/home/exampleperson', '/Users/exampleperson', 'C:/Users/exampleperson',
    '/mnt/c/Users/exampleperson', '//wsl.localhost/SampleOS/home/exampleperson']) {
    const mode = 'relative';
    const masker = new TrajectoryMasker({ noHostContext: true, mode, homeDir });
    for (const project of ['work/sampleapp', 'sampleapp', 'worktrees/sampleapp']) {
      const input = { text: 'open ' + homeDir + '/' + project + '/src/file.js now' };
      const captured = masker.maskTrajectory(input);
      assert.equal(captured.ok, true);
      for (const masked of [captured.masked, remaskTrajectoryPaths(input, { mode })]) {
        assert.doesNotMatch(masked.text, /SampleOS|exampleperson|sampleapp/i);
        assert.match(masked.text, /^open [.~]\/.*\/src\/file\.js now$/);
        assert.deepEqual(remaskTrajectoryPaths(masked, { mode }), masked);
      }
    }
  }
});

await test('21i. Repair embedded home paths without changing surrounding text, aliases or document references', async () => {
  const cases = [
    ['line "prefix', '/home/exampleperson/work/sampleapp', '/file.js\\nnext" end'],
    ['line \u2192', '/Users/exampleperson/sampleapp', '/file.js end'],
    ['text "note', 'D:\\Users\\exampleperson\\work\\sampleapp', '\\lib.js" end'],
    ['open "file:', '/home/exampleperson/work/sampleapp', '/file.js" now'],
    ['open "file:', '/Users/exampleperson/work/sampleapp', '/file.js" now'],
    ['see "prefix', '\\/home\\/exampleperson\\/sampleapp', '\\/file.js" now'],
    ['see "prefix', '/Users/exampleperson\\u002fwork\\u002fsampleapp', '/file.js" now'],
    ['see "path', '/wsl/SampleOS/home/exampleperson/work\\sampleapp', '\\x1b[0mnext" now'],
    ['see "path', '/wsl/wsl_abc123/home/exampleperson/proj_abcdef', '/file.js" now'],
    ['see "path', '/wsl/SampleOS/home/user_abc123/proj_abcdef', '/file.js" now'],
    ['check "https://example.com', '/home/exampleperson', '?view=1#top" now'],
    ['check `http://localhost:8123', '/c/Users/exampleperson/work/sampleapp', '/a.js` now'],
    ['see https://example.com', '/Users/exampleperson', '! Next sentence.'],
    ['see https://example.com', '/home/exampleperson', '. Next sentence.'],
  ];
  for (const mode of ['randomized', 'normalized', 'relative']) {
    const masker = new TrajectoryMasker({ mode, noHostContext: true });
    for (const [start, path, end] of cases) {
      const text = start + path + end;
      assert.ok(auditTrajectory({ text }).hasCritical);
      for (const masked of [masker.maskText(text), remaskTrajectoryPaths({ text }, { mode }).text]) {
        assert.ok(masked.startsWith(start) && masked.endsWith(end) && masked.length > start.length + end.length);
        assert.doesNotMatch(masked, /exampleperson|sampleapp|SampleOS/i);
        assert.equal(auditTrajectory({ text: masked }).hasCritical, false);
        assert.equal(remaskTrajectoryPaths({ text: masked }, { mode }).text, masked);
      }
    }
    const text = 'see "docs/wsl/setup/home/readme.md" and "https://example.com/home/user_abc123" now';
    assert.equal(masker.maskText(text), text);
    assert.equal(auditTrajectory({ text }).hasCritical, false);
    for (const ambiguous of ['see https://example.com/home/exampleperson now', 'see "https://example.com/Users/exampleperson']) {
      assert.ok(auditTrajectory({ text: masker.maskText(ambiguous) }).hasCritical);
    }
  }
});

await test('21j. Detail, preview and six formats repair embedded paths after policy checks and count each leak once', async () => {
  const service = createTrajectoryService({ dataDir: makeTempDataDir('embedded-homes') });
  const overrides = [{
    match: { model_provider: 'ollama', model_name: 'qwen2.5-coder' },
    training_allowed: true, policy_basis: 'Synthetic export test', custom_agreement: makeValidAgreement(),
  }, { match: { model_provider: 'xai' }, collection_allowed: false, policy_basis: 'Synthetic restriction' }];
  const content = 'before "source/wsl/SampleOS/home/exampleperson/work/sampleapp/file.js"\n'
    + 'also "https://example.com/Users/exampleperson" after';
  for (const format of ['debug_trace', ...TRAINING_EXPORT_FORMATS]) {
    const options = { format, overrides };
    const input = {
      sessionId: 's-embedded', agent_role: format === 'gm_only' ? 'gm' : 'worker', overrides,
      model: { provider: 'ollama', model: 'qwen2.5-coder' },
      inputMessages: [{ role: 'user', content }],
      events: [{ type: 'text.delta', text: 'Done.' }],
    };
    const trace = normalizeTrajectory(input);
    const restricted = normalizeTrajectory({
      ...input, sessionId: 's-restricted', inputMessages: [{ role: 'user', content: 'prefix/home/blocked/dir' }],
      ...(format === 'debug_trace'
        ? { model: { provider: 'xai', model: 'grok-3' } }
        : { participants: [{ role: 'worker', model: { provider: 'harness', harness: 'codex', model: 'gpt-5-codex' } }] }),
    });
    const before = JSON.stringify([trace, restricted]);
    service.storage.get = () => trace;
    service.storage.loadAll = () => [{ trajectory: trace }, { trajectory: restricted }];
    for (const pathMaskMode of ['randomized', 'normalized', 'relative']) {
      service.updateSettings({ pathMaskMode, trainingExportEnabled: true });
      const view = service.getItem(trace.trajectory_id);
      const review = service.reviewExport(options);
      const result = service.exportJsonl(options);
      assert.equal(view.audit.hasCritical, false);
      assert.equal(review.criticalCount, 0);
      assert.equal(review.excludedByPolicyCount, 1);
      assert.equal(result.excludedByPolicyCount, 1);
      assert.equal(result.lineCount, 1);
      assert.ok(validateExportLine(result.jsonl, format).ok);
      for (const record of [view.trajectory, review.samples[0], JSON.parse(result.jsonl)]) {
        assert.equal(auditTrajectory(record).hasCritical, false);
        assert.doesNotMatch(JSON.stringify(record), /exampleperson|sampleapp|SampleOS|blocked\/dir/i);
        const text = (record.messages || record.context_messages)[0].content;
        assert.match(text, /^before "source.+file\.js"\nalso "https:\/\/example\.com\/.+" after$/);
      }
      const raw = { ...options, remaskPaths: false };
      const refused = service.reviewExport(raw);
      assert.equal(refused.criticalCount, 1);
      assert.equal(refused.criticalWarnings[0].kind, 'raw_user_path');
      assert.equal(refused.samples.length, 0);
      const blocked = service.exportJsonl(raw);
      assert.equal(blocked.code, 'AUDIT_FAILED');
      assert.equal(blocked.criticalWarnings.length, 1);
      assert.equal(blocked.jsonl, '');
      const other = { ...trace, trajectory_id: 'traj_other_embedded' };
      assert.equal(reviewExport([trace, other], { ...raw, pathMaskMode, trainingExportEnabled: true }).criticalCount, 2);
      assert.equal(JSON.stringify([trace, restricted]), before);
    }
  }
});

await test('21k. Keep relative source references only with a clear root and file leaf', async () => {
  const docs = 'docs/wsl/setup/home/readme.md';
  const src = 'src/pages/home/index.tsx';
  const app = 'app/Users/profile.js';
  const examples = [src, app, './src/home/page.jsx', 'open "' + src + '" and ' + app + ' now',
    'see ' + docs + ' then ~/work/project/file.js', 'see ' + app + ' and ./src/main.js',
    "cases: '" + src + "', '" + app + "', '" + docs + "'\\n"];
  for (const mode of ['randomized', 'normalized', 'relative']) {
    const masker = new TrajectoryMasker({ mode, noHostContext: true });
    for (const text of examples) {
      assert.equal(masker.maskText(text), text);
      assert.equal(remaskTrajectoryPaths({ text }, { mode }).text, text);
      assert.equal(auditTrajectory({ text }).hasCritical, false);
    }
    const text = 'see ' + docs + ' and ' + src + ' then /home/exampleperson/work/sampleapp/file.js';
    const masked = remaskTrajectoryPaths({ text }, { mode });
    assert.ok(masked.text.startsWith(text.slice(0, text.indexOf('/home/exampleperson'))));
    assert.equal(auditTrajectory(masked).hasCritical, false);
    assert.deepEqual(remaskTrajectoryPaths(masked, { mode }), masked);
  }
  for (const text of [
    '/' + src, '/home/index.tsx', '/Users/profile.js', 'prefix/Users/profile.js', 'app/Users/exampleperson',
    'app/Users/exampleperson/profile.js', 'https://example.com/' + app, 'https://example.com/?path=' + src,
    'src/wsl/SampleOS/home/index.tsx', '/wsl/SampleOS/home/index.tsx', 'C:\\' + src,
    '/mnt/c/Users/profile.js', 'C:/Users/profile.js', 'src/home/' + FAKE_GH + '.tsx',
  ]) {
    const record = { trajectory_id: 'traj_reference', messages: [{ role: 'user', content: text }] };
    const blocked = exportJsonl([record], { format: 'debug_trace', overrides: [], remaskPaths: false });
    assert.equal(blocked.code, 'AUDIT_FAILED');
    assert.equal(blocked.jsonl, '');
  }
});

await test('21l. Detect and mask the whole account name across spaces, punctuation and escaped separators', async () => {
  const names = ['demo second', 'demo\u3000second', "demo'second", 'demo+second', 'demo@second',
    '.demo', 'demo$second', 'demo%20second', 'demo(second)', 'demo,second', 'user_123abc second', 'user!second'];
  const paths = ['/home/', '/Users/', 'C:\\Users\\', '/mnt/c/Users/', '/wsl/distro/home/',
    '\\\\wsl$\\distro\\home\\', '\\/home\\/', 'see "prefix/home/'];
  for (const mode of ['randomized', 'normalized', 'relative']) {
    const masker = new TrajectoryMasker({ mode, noHostContext: true });
    for (const root of paths) {
      const sep = root.endsWith('\\/') ? '\\/' : root.at(-1);
      for (const name of names) {
        const text = root + [name, 'work', 'sampleapp', 'file.js'].join(sep) + (root.startsWith('see') ? '" now' : '');
        assert.ok(auditTrajectory({ text }).criticalWarnings.some(w => w.kind === 'raw_user_path'));
        for (const masked of [masker.maskText(text), remaskTrajectoryPaths({ text }, { mode }).text]) {
          assert.doesNotMatch(masked, /demo|second|sampleapp/i);
          assert.ok(masked.includes('file.js'));
          assert.equal(auditTrajectory({ text: masked }).hasCritical, false);
          assert.equal(remaskTrajectoryPaths({ text: masked }, { mode }).text, masked);
        }
      }
    }
    for (const text of ['open "/home/demo second" now', 'D:\\Users\\demo second', "/Users/demo'second"]) {
      const record = { trajectory_id: 'traj_extended', messages: [{ role: 'user', content: text }] };
      const opts = { format: 'debug_trace', overrides: [], pathMaskMode: mode };
      assert.equal(exportJsonl([record], { ...opts, remaskPaths: false }).code, 'AUDIT_FAILED');
      const out = exportJsonl([record], opts);
      assert.equal(out.lineCount, 1);
      assert.doesNotMatch(out.jsonl, /demo|second/i);
    }
  }
});

await test('21m. Warning counts are independent of the display limits and repeated audit stages', async () => {
  const rows = Array.from({ length: 54 }, (_, i) => ({
    trajectory_id: 'traj_warning_' + i, messages: [{ role: 'user', content: 'test 192.0.2.35' }],
  }));
  const opts = { format: 'debug_trace', overrides: [], remaskPaths: false };
  const review = reviewExport(rows, opts);
  assert.equal(review.warningCount, 54);
  assert.equal(review.warnings.length, 25);
  assert.equal(review.criticalCount, 0);
  assert.equal(review.blocked, false);
  rows.push({ trajectory_id: 'traj_last', messages: [{ role: 'user', content: '/home/demo+second' }] });
  const mixed = reviewExport(rows, opts);
  assert.equal(mixed.criticalCount, 1);
  assert.equal(mixed.criticalWarnings[0].trajectory_id, 'traj_last');
  assert.equal(mixed.samples.length, 0);
  assert.equal(exportJsonl(rows, opts).code, 'AUDIT_FAILED');
});

await test('21n. Evaluate the original model for detail and export without exposing policy paths', async () => {
  const dataDir = makeTempDataDir('inspect-policy');
  const model = '/home/demo/work/sampleapp';
  writeOverrides(dataDir, [{
    match: { model_provider: 'ollama', model_name: model }, training_allowed: true,
    policy_basis: 'Synthetic local model', custom_agreement: makeValidAgreement(),
  }]);
  const service = createTrajectoryService({ dataDir });
  const record = {
    trajectory_id: 'traj_model_policy', schema_version: '1.0.0', source_agent: 'ollama',
    metadata: { provider: 'ollama' }, messages: [{ role: 'user', content: 'question' }, { role: 'assistant', content: 'answer' }],
  };
  for (const pathMaskMode of ['randomized', 'normalized', 'relative']) {
    service.updateSettings({ pathMaskMode, trainingExportEnabled: true });
    for (const source_model of [model, 'ollama: ' + model]) {
      const raw = { ...record, source_model };
      const before = JSON.stringify(raw);
      service.storage.get = () => raw;
      service.storage.loadAll = () => [{ trajectory: raw }];
      const expected = evaluateTrajectoryPolicy(raw, { dataDir });
      const view = service.getItem(raw.trajectory_id);
      assert.equal(expected.policy.training_allowed, source_model === model);
      assert.equal(view.policyEvaluation.policy.training_allowed, expected.policy.training_allowed);
      assert.equal(view.policyEvaluation.provenance.status, expected.provenance.status);
      assert.doesNotMatch(JSON.stringify(view), /demo|sampleapp/);
      const review = service.reviewExport({ format: 'openai_messages', includeIncomplete: true });
      assert.equal(review.excludedByPolicyCount, expected.policy.training_allowed ? 0 : 1);
      assert.equal(JSON.stringify(raw), before);
    }
  }
});

await test('21o. Home names stop at shell syntax, closing quotes and independent paths', async () => {
  for (const mode of ['randomized', 'normalized', 'relative']) {
    const masker = new TrajectoryMasker({ mode, noHostContext: true });
    for (const root of ['/home/', '/Users/', 'C:\\Users\\', '/wsl/distro/home/', '//wsl.localhost/distro/home/']) {
      for (const user of ['exampleperson', 'user_ab1234']) {
        const home = root + user;
        const alias = masker.maskPath(home);
        const tails = [' && npm test', '&&npm test', ' || exit 1', ' | cat', '; npm test', ' --format json',
          ' -o result.log', ' 2> output.txt', ' KEY=value', ' ./src/main.js', ' ../file.txt', ' "next arg"'];
        if (user === 'user_ab1234') tails.push(' followed by text', ' nextArgument', ' next.js');
        for (const tail of tails) {
          const text = 'cd ' + home + tail;
          assert.equal(masker.maskText(text), 'cd ' + alias + tail);
          const masked = remaskTrajectoryPaths({ text }, { mode });
          assert.ok(masked.text.endsWith(tail) && !masked.text.includes('exampleperson'));
          assert.equal(auditTrajectory(masked).hasCritical, false);
          assert.deepEqual(remaskTrajectoryPaths(masked, { mode }), masked);
        }
      }
    }
    for (const join of [' && cd ', ' --destination=', ' \u3001 then label', ', see label']) {
      const text = 'cd /home/user_ab1234' + join + '/home/otherperson/work/otherapp/file.js';
      assert.ok(auditTrajectory({ text }).hasCritical);
      const masked = remaskTrajectoryPaths({ text }, { mode });
      assert.ok(masked.text.includes(join) && masked.text.endsWith('/file.js'));
      assert.doesNotMatch(masked.text, /otherperson|otherapp/);
      assert.equal(auditTrajectory(masked).hasCritical, false);
      assert.deepEqual(remaskTrajectoryPaths(masked, { mode }), masked);
    }
    for (const name of ['demo & second', 'demo -second', 'demo arg=second', 'demo=second']) {
      const text = 'cd "/home/' + name + '/work/sampleapp/file.js" && npm test';
      const masked = remaskTrajectoryPaths({ text }, { mode });
      assert.doesNotMatch(masked.text, /demo|second|sampleapp/);
      assert.ok(masked.text.endsWith('/file.js" && npm test'));
    }
    const escaped = masker.maskText('open \\"/home/demo second\\" now');
    assert.ok(escaped.startsWith('open \\"') && escaped.endsWith('\\" now'));
    assert.doesNotMatch(escaped, /demo|second/);
    for (const value of ['exampleperson', 'user_ab1234=exampleperson']) {
      const text = 'check "https://example.com/?f=/home/' + value + '&next=1" now';
      assert.ok(auditTrajectory({ text }).hasCritical);
      const masked = remaskTrajectoryPaths({ text }, { mode });
      assert.doesNotMatch(masked.text, /exampleperson/);
      assert.ok(masked.text.endsWith('&next=1" now'));
      assert.equal(auditTrajectory(masked).hasCritical, false);
      assert.deepEqual(remaskTrajectoryPaths(masked, { mode }), masked);
    }
  }
});

await test('21p. Keep registered workspaces with multiword accounts and reject ambiguous unquoted names', async () => {
  for (const mode of ['randomized', 'normalized', 'relative']) {
    for (const prefix of ['/home/', 'D:/Users/', '//wsl.localhost/SampleOS/home/']) {
      const workspace = prefix + 'demo second/sampleapp hiddenpart';
      const raw = { environment: { workspace }, text: 'check "' + workspace + '/file.js" now' };
      const captured = new TrajectoryMasker({ mode, noHostContext: true, workspace }).maskTrajectory(raw);
      assert.ok(captured.ok);
      for (const record of [captured.masked, remaskTrajectoryPaths(raw, { mode })]) {
        assert.doesNotMatch(JSON.stringify(record), /demo|second|sampleapp|hiddenpart|SampleOS/);
        assert.ok(record.text.endsWith('/file.js" now'));
        assert.equal(auditTrajectory(record).hasCritical, false);
      }
    }
    for (const content of ['open /home/demo second', 'check C:\\Users\\demo second', 'cd /home/user_ab1234 and path/file.js']) {
      const record = { trajectory_id: 'traj_ambiguous', messages: [{ role: 'user', content }] };
      const opts = { format: 'debug_trace', overrides: [], pathMaskMode: mode };
      assert.equal(remaskTrajectoryPaths(record, { mode }).messages[0].content, content);
      assert.equal(reviewExport([record], opts).samples.length, 0);
      const result = exportJsonl([record], opts);
      assert.equal(result.code, 'AUDIT_FAILED');
      assert.equal(result.jsonl, '');
    }
  }
});

await test('21q. Registered home names stop before prose and shell syntax without matching account prefixes', async () => {
  for (const mode of ['randomized', 'normalized', 'relative']) {
    for (const root of ['/home/', '/Users/', 'D:\\Users\\', '/mnt/d/Users/', '/wsl/FixtureOS/home/']) {
      const sep = root.at(-1);
      for (const username of ['unitprefix', 'unitprefix unittail']) {
        const homeDir = root + username;
        const masker = new TrajectoryMasker({ mode, noHostContext: true, homeDir, username });
        for (const suffix of [' is the working directory.', ' \u306f\u4f5c\u696d\u5834\u6240\u3067\u3059\u3002',
          ', followed by text.', ' && npm test', ' --format json', ' "next argument"']) {
          const captured = masker.maskTrajectory({ text: 'note ' + homeDir + suffix });
          assert.ok(captured.ok);
          const { text } = captured.masked;
          assert.ok(text.startsWith('note ') && text.endsWith(suffix));
          assert.doesNotMatch(text, /unitprefix|unittail|FixtureOS/i);
          assert.deepEqual(remaskTrajectoryPaths(captured.masked, { mode }), captured.masked);
        }
        const quoted = masker.maskText('cd "' + homeDir + '" && cat ./work/keep.js');
        assert.ok(quoted.endsWith('" && cat ./work/keep.js'));
        const pair = masker.maskText('note ' + homeDir + ' and /home/otherunit/work/otherproject/file.js');
        assert.ok(pair.includes(' and ') && pair.endsWith('/file.js'));
        assert.doesNotMatch(pair, /unitprefix|unittail|otherunit|otherproject/);
      }
      const masker = new TrajectoryMasker({ mode, noHostContext: true, homeDir: root + 'unitprefix', username: 'unitprefix' });
      const longer = masker.maskTrajectory({ text: root + 'unitprefix unittail' });
      assert.ok(longer.ok);
      assert.doesNotMatch(longer.masked.text, /unitprefix|unittail/);
      for (const account of ['unitprefix.unittail', 'unitprefix unittail', 'unitprefix -unittail', 'unitprefix; unittail']) {
        const text = root + [account, 'work', 'fixtureproject', 'file.js'].join(sep);
        const captured = masker.maskTrajectory({ text });
        assert.ok(captured.ok && captured.masked.text.endsWith('file.js'));
        assert.doesNotMatch(captured.masked.text, /unitprefix|unittail|fixtureproject|FixtureOS/i);
        assert.ok(auditTrajectory({ text }).hasCritical);
      }
    }
  }
});

await test('21r. Repair a partial legacy alias only with a matching account or directory boundary', async () => {
  for (const mode of ['randomized', 'normalized', 'relative']) {
    const opts = { format: 'debug_trace', overrides: [], pathMaskMode: mode };
    for (const root of ['/home/', 'D:\\Users\\', '/d/Users/', '//wsl.localhost/FixtureOS/home/']) {
      const sep = root.at(-1);
      const username = 'unitprefix unittail';
      const homeDir = root + username;
      const workspace = homeDir + sep + 'work' + sep + 'fixtureproject';
      const masker = new TrajectoryMasker({ noHostContext: true, mode, homeDir, username });
      for (const alias of ['user', 'user_ab1234']) {
        for (const suffix of ['', ' && npm test', ' is the root.', sep + 'work' + sep + 'fixtureproject' + sep + 'file.js']) {
          const content = root + alias + ' unittail' + suffix;
          const record = { trajectory_id: 'traj_partial', environment: { workspace }, messages: [{ role: 'user', content }] };
          const before = JSON.stringify(record);
          const captured = masker.maskTrajectory({ content });
          assert.ok(captured.ok);
          const patched = remaskTrajectoryPaths(record, { mode });
          for (const value of [captured.masked.content, patched.messages[0].content]) {
            assert.doesNotMatch(value, /unitprefix|unittail|fixtureproject|FixtureOS/i);
            assert.ok(value.endsWith(suffix.startsWith(sep) ? 'file.js' : suffix));
          }
          assert.deepEqual(remaskTrajectoryPaths(patched, { mode }), patched);
          assert.equal(exportJsonl([record], opts).lineCount, 1);
          assert.equal(exportJsonl([record], { ...opts, remaskPaths: false }).code, 'AUDIT_FAILED');
          assert.equal(JSON.stringify(record), before);
        }
      }
      for (const username of ['unitprefix & unittail', 'unitprefix&&unittail', 'unitprefix opt=unittail', 'unitprefix; unittail']) {
        const homeDir = root + username;
        const text = 'cd "' + homeDir + '" && npm test';
        const captured = new TrajectoryMasker({ noHostContext: true, mode, homeDir, username }).maskTrajectory({ text });
        assert.ok(captured.ok && captured.masked.text.endsWith('" && npm test'));
        assert.doesNotMatch(captured.masked.text, /unitprefix|unittail|FixtureOS/i);
      }
    }
    const safe = 'cd /home/user_ab1234 nextArgument';
    const other = { environment: { worktree: '/Users/unitprefix nextArgument/work/fixtureproject' }, text: safe };
    assert.ok(remaskTrajectoryPaths(other, { mode }).text.endsWith(' nextArgument'));
    const known = new TrajectoryMasker({ noHostContext: true, mode, homeDir: '/home/unitprefix' });
    assert.ok(auditTrajectory({ text: known.maskText('https://example.com/home/unitprefix') }).hasCritical);
  }
});

await test('21s. A line break must not expose the last word of a home directory', async () => {
  for (const mode of ['randomized', 'normalized', 'relative']) {
    const opts = { format: 'debug_trace', pathMaskMode: mode, overrides: [] };
    const masker = new TrajectoryMasker({ mode, noHostContext: true });
    for (const root of ['/home/', '/Users/', 'D:\\Users\\', '/mnt/d/Users/', '/wsl/distro/home/']) {
      for (const end of ['\n', '\r\n', '\\n']) {
        const content = 'open ' + root + 'unitprefix unittail' + end + 'next /home/otherunit/work/secondproj/end.js';
        const raw = { trajectory_id: 'traj_line', messages: [{ role: 'user', content }] };
        const captured = masker.maskTrajectory(raw);
        assert.ok(captured.ok);
        assert.doesNotMatch(captured.masked.messages[0].content, /unitprefix|unittail|otherunit|secondproj/);
        assert.ok(captured.masked.messages[0].content.endsWith('end.js'));
        const review = reviewExport([raw], opts);
        if (review.blocked) {
          assert.equal(review.code, 'AUDIT_FAILED');
          assert.equal(review.samples.length, 0);
        } else {
          assert.equal(review.matchedCount, 1);
          assert.doesNotMatch(JSON.stringify(review.samples), /unitprefix|unittail|otherunit|secondproj/);
        }
        assert.equal(reviewExport([raw], { ...opts, remaskPaths: false }).hasCritical, true);
        assert.equal(raw.messages[0].content, content);
        const ambiguous = { ...raw, messages: [{ role: 'user', content: 'open ' + root + 'user_ab1234 unittail thirdpart' + end + 'next' }] };
        const blocked = reviewExport([ambiguous], opts);
        assert.equal(blocked.code, 'AUDIT_FAILED');
        assert.equal(blocked.samples.length, 0);
      }
    }
  }
});

await test('21t. Quote the freshly captured home before a sentence and newline, never an existing alias', async () => {
  const username = 'unitowner';
  const homeDir = '/home/' + username;
  const suffix = ' is my folder.\n';
  for (const mode of ['randomized', 'normalized', 'relative']) {
    const masker = new TrajectoryMasker({ mode, noHostContext: true, homeDir, username });
    const opts = { format: 'debug_trace', pathMaskMode: mode, overrides: [] };
    const trace = home => ({ trajectory_id: 'traj_sentence', messages: [{ role: 'user', content: 'note ' + home + suffix }] });
    const alias = masker.maskPath(homeDir);
    const captured = masker.maskTrajectory(trace(homeDir));
    assert.ok(captured.ok);
    assert.equal(captured.masked.messages[0].content, 'note "' + alias + '"' + suffix);
    assert.equal(reviewExport([captured.masked], opts).hasCritical, false);
    assert.deepEqual(remaskTrajectoryPaths(captured.masked, { mode }), captured.masked);
    const legacy = trace(mode === 'relative' ? '/home/user' : alias);
    assert.equal(masker.maskTrajectory(legacy).ok, false);
    assert.deepEqual(remaskTrajectoryPaths(legacy, { mode }), legacy);
    assert.equal(reviewExport([legacy], opts).code, 'AUDIT_FAILED');
  }
});

await test('21u. Worker review and export keep bounded home literals and never expose partial accounts', async () => {
  const overrides = [{
    match: { model_provider: 'ollama', model_name: 'qwen2.5-coder' },
    training_allowed: true, policy_basis: 'Synthetic worker test', custom_agreement: makeValidAgreement(),
  }];
  const worker = content => normalizeTrajectory({
    sessionId: 's-boundaries', agent_role: 'worker', overrides,
    model: { provider: 'ollama', model: 'qwen2.5-coder' },
    inputMessages: [{ role: 'user', content }], events: [{ type: 'text.delta', text: 'Done.' }],
  });
  for (const pathMaskMode of ['randomized', 'normalized', 'relative']) {
    const options = { format: 'worker_only', pathMaskMode, overrides };
    const paired = worker('check /home/user_ab1234 and X:/Users/unitother/work/unitproject/file.js');
    const pairedOutput = exportJsonl([paired], options);
    assert.equal(pairedOutput.lineCount, 1);
    assert.match(JSON.parse(pairedOutput.jsonl).messages[0].content, / and .*file\.js$/);
    assert.doesNotMatch(pairedOutput.jsonl, /unitother|unitproject/);
    for (const root of ['/home/', '/Users/', 'X:\\Users\\', '/mnt/x/Users/', '/wsl/UnitOS/home/']) {
      for (const [open, close] of [['*', '*'], ['**', '**'], ['(', ')'], ['[', ']'], ['{', '}']]) {
        const text = 'see ' + open + root + 'unitname' + close + '\tthen /home/unitother/work/unitproject/file.js';
        const raw = worker(text);
        const before = JSON.stringify(raw);
        const review = reviewExport([raw], options);
        const output = exportJsonl([raw], options);
        assert.equal(review.criticalCount, 0);
        assert.equal(output.lineCount, 1);
        assert.doesNotMatch(output.jsonl, /unitname|unitother|unitproject|UnitOS/i);
        const record = JSON.parse(output.jsonl);
        const value = record.messages[0].content;
        assert.ok(value.startsWith('see ' + open) && value.includes(close + '\tthen ') && value.endsWith('file.js'));
        assert.equal(auditTrajectory(record).hasCritical, false);
        assert.deepEqual(remaskTrajectoryPaths(record, { mode: pathMaskMode }), record);
        assert.equal(JSON.stringify(raw), before);
        assert.equal(exportJsonl([raw], { ...options, remaskPaths: false }).code, 'AUDIT_FAILED');
      }
      for (const account of ['unitname unittail', 'user_ab1234 unittail']) {
        for (const text of [
          '**' + root + account + '**',
          root + account + ', X:\\Users\\unitother\\work\\unitproject\\file.js',
          root + account + '?query=1',
        ]) {
          const trace = worker(text);
          const capture = new TrajectoryMasker({ mode: pathMaskMode, noHostContext: true }).maskTrajectory(trace);
          assert.equal(capture.ok, false);
          const review = reviewExport([trace], options);
          const output = exportJsonl([trace], options);
          assert.equal(review.criticalCount, 1);
          assert.equal(review.samples.length, 0);
          assert.equal(output.code, 'AUDIT_FAILED');
          assert.equal(output.jsonl, '');
        }
      }
    }
    const rows = [worker('safe'), worker('see **/home/unitname**'), worker('cd /home/user_ab1234 and path/file.js'),
      worker('**/home/' + FAKE_OPENAI + '**'), worker('https://example.com/home/unitname')];
    const before = JSON.stringify(rows);
    const review = reviewExport(rows, options);
    assert.equal(review.matchedCount, rows.length);
    assert.equal(review.criticalCount, 3);
    assert.equal(review.samples.length, 0);
    assert.equal(exportJsonl(rows, options).jsonl, '');
    assert.equal(JSON.stringify(rows), before);
  }
});

const workerOptions = { exportMode: 'training', format: 'worker_only', licenseFilter: 'all' };
const blockedWorkerText = 'cd /home/user_ab1234 and path/file.js';

function workerFixture(pathCount = 1, cleanCount = 1) {
  const dataDir = makeTempDataDir('worker-review');
  const rule = {
    match: { model_provider: 'ollama', model_name: 'qwen2.5-coder' },
    training_allowed: true, policy_basis: 'Synthetic worker test', custom_agreement: makeValidAgreement(),
  };
  writeOverrides(dataDir, [rule]);
  const service = createTrajectoryService({ dataDir });
  service.updateSettings({ trainingExportEnabled: true });
  const base = normalizeTrajectory({
    sessionId: 'fixture', agent_role: 'worker', overrides: [rule],
    model: { provider: 'ollama', model: 'qwen2.5-coder' },
    inputMessages: [{ role: 'user', content: 'Synthetic request' }], events: [{ type: 'text.delta', text: 'Done.' }],
  });
  const make = (id, content) => ({
    ...base, trajectory_id: id, messages: [{ ...base.messages[0], content }, ...base.messages.slice(1)],
  });
  const rows = [
    ...Array.from({ length: pathCount }, (_, i) => make('case_' + i, blockedWorkerText)),
    ...Array.from({ length: cleanCount }, (_, i) => make('case_' + i + '_keep', 'Allowed ' + i)),
  ];
  service.storage.loadAll = () => rows.map(trajectory => ({ trajectory }));
  const offer = () => {
    const review = service.reviewExport(workerOptions);
    assert.equal(review.workerPathReview?.step, 'review');
    return { ...workerOptions, workerPathTicket: review.workerPathReview.ticket };
  };
  const confirm = () => {
    const review = service.reviewExport(offer());
    assert.equal(review.workerPathReview?.step, 'save');
    return { ...workerOptions, workerPathTicket: review.workerPathReview.ticket };
  };
  return { dataDir, rule, service, make, rows, offer, confirm };
}

await test('21v. Worker training rechecks precisely the retained rows and saves that selection once', async () => {
  const { service, rows, make } = workerFixture(9, 432);
  const expected = rows.slice(9).map(t => t.trajectory_id);
  for (let i = 0; i < 24; i++) {
    const t = make('restricted_' + i, 'Excluded by provenance');
    t.metadata = { ...t.metadata, provenance: { has_restricted_upstream: true } };
    rows.unshift(t);
  }
  for (let i = 0; i < 4; i++) {
    const t = make('unfinished_' + i, 'Excluded by default');
    t.outcome = { ...t.outcome, completion_state: 'incomplete' };
    rows.push(t);
  }
  const before = JSON.stringify(rows);
  const review = service.reviewExport(workerOptions);
  assert.deepEqual([review.totalScanned, review.excludedByPolicyCount, review.matchedCount,
    review.estimatedLines, review.criticalCount], [469, 24, 441, 441, 9]);
  assert.equal(review.blocked, true);
  assert.equal(review.samples.length, 0);
  const blocked = service.exportJsonl(workerOptions);
  assert.equal(blocked.code, 'AUDIT_FAILED');
  assert.equal(blocked.jsonl.length, 0);
  const offer = blocked.workerPathReview;
  assert.deepEqual([offer.step, offer.excludedCount, offer.remainingCount], ['review', 9, 432]);
  const recheck = service.reviewExport({ ...workerOptions, workerPathTicket: offer.ticket });
  assert.equal(recheck.ok, true);
  assert.equal(recheck.samples.length, 0);
  assert.deepEqual([recheck.totalScanned, recheck.excludedByPolicyCount, recheck.excludedByPathCount,
    recheck.matchedCount, recheck.estimatedLines, recheck.criticalCount], [469, 24, 9, 432, 432, 0]);
  assert.ok(recheck.workerPathReview.step === 'save' && recheck.workerPathReview.ticket !== offer.ticket);
  const options = { ...workerOptions, workerPathTicket: recheck.workerPathReview.ticket };
  const saved = service.exportJsonl(options);
  assert.deepEqual([saved.trajectoryCount, saved.lineCount, saved.excludedByPolicyCount, saved.excludedByPathCount],
    [432, 432, 24, 9]);
  const lines = saved.jsonl.trimEnd().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(lines.map(t => t.trajectory_id), expected);
  assert.ok(lines.every(t => validateExportLine(t, 'worker_only').ok && !auditTrajectory(t).hasCritical));
  assert.ok(!saved.jsonl.includes(blockedWorkerText));
  assert.equal(service.exportJsonl(options).code, 'WORKER_REVIEW_CHANGED');
  assert.equal(service.exportJsonl(workerOptions).code, 'AUDIT_FAILED');
  assert.ok(JSON.stringify(rows) === before);
});

await test('21w. Worker exclusion uses all findings and rejects mixed secrets, ambiguous IDs and empty selections', async () => {
  const { service, rows, confirm, make } = workerFixture(45, 1);
  rows[0].messages[0].content += '\n' + blockedWorkerText;
  const full = service.reviewExport(workerOptions);
  assert.equal(full.criticalWarnings.length, 20);
  assert.equal(full.criticalCount, 45);
  assert.equal(full.workerPathReview.excludedCount, 45);
  assert.equal(service.exportJsonl(confirm()).lineCount, 1);
  for (const bad of [
    make('hidden_secret', FAKE_OPENAI),
    make('hidden_mixed', blockedWorkerText + '\n' + FAKE_OPENAI),
    make(rows[0].trajectory_id, 'Duplicate'),
    make(rows[0].trajectory_id, blockedWorkerText),
    make('', blockedWorkerText),
  ]) {
    rows.push(bad);
    const review = service.reviewExport(workerOptions);
    assert.equal(review.blocked, true);
    assert.ok(!review.workerPathReview);
    const out = service.exportJsonl(workerOptions);
    assert.ok(out.blocked && !out.jsonl && !out.workerPathReview);
    rows.pop();
  }
  for (const format of ['debug_trace', ...TRAINING_EXPORT_FORMATS.filter(f => f !== 'worker_only')]) {
    assert.ok(!service.reviewExport({ format }).workerPathReview);
  }
  rows.pop();
  assert.ok(!service.reviewExport(workerOptions).workerPathReview);
  assert.equal(service.exportJsonl(workerOptions).code, 'AUDIT_FAILED');
});

await test('21x. Worker confirmations fail closed on stale, forged, changed, cancelled or out-of-order requests', async () => {
  const { service, rows, offer, confirm, make, dataDir, rule } = workerFixture();
  const refuse = options => {
    const out = service.exportJsonl(options);
    assert.ok(out.blocked && !out.jsonl && !out.lineCount && !out.workerPathReview);
  };
  refuse(offer());
  refuse({ ...workerOptions, workerPathTicket: null });
  refuse({ ...workerOptions, workerPathTicket: ['case_0'] });
  const previous = confirm();
  const newer = offer();
  refuse(previous);
  service.cancelWorkerReview(previous.workerPathTicket);
  assert.ok(service.reviewExport(newer).ok);
  const cancelled = confirm();
  service.cancelWorkerReview(cancelled.workerPathTicket);
  refuse(cancelled);
  for (const change of [
    { format: 'full' }, { exportMode: 'debug' }, { model: 'qwen' }, { verifiedOnly: true },
    { licenseFilter: 'with_agreement' }, { filters: {} }, { includeIncomplete: true },
    { workerPathTicket: 'forged' }, { overrides: [rule] }, { ignoredIds: ['case_0'] },
  ]) refuse({ ...confirm(), ...change });
  for (const change of [
    () => rows.push(make('new_safe', 'Safe')), () => rows.push(make('new_path', blockedWorkerText)),
    () => rows.pop(), () => rows.reverse(),
    () => { rows[1] = make(rows[1].trajectory_id, 'Different safe content'); },
    () => { rows[1] = make(rows[1].trajectory_id, blockedWorkerText); },
    () => { rows[1] = make(rows[1].trajectory_id, FAKE_OPENAI); },
    () => { rows[0] = make(rows[0].trajectory_id, blockedWorkerText + '\n' + FAKE_OPENAI); },
    () => { rows[0] = make(rows[0].trajectory_id, 'Resolved'); },
    () => { rows[1] = make(rows[1].trajectory_id, 'https://synthetic.invalid'); },
  ]) {
    const original = rows.slice();
    const approved = confirm();
    change();
    refuse(approved);
    rows.splice(0, rows.length, ...original);
  }
  const changed = offer();
  rows.push(make('added_before_review', 'New'));
  const stale = service.reviewExport(changed);
  assert.ok(stale.blocked && !stale.workerPathReview && !stale.samples.length);
  const policyChange = confirm();
  writeOverrides(dataDir, [{ ...rule, policy_basis: 'Updated synthetic terms' }]);
  refuse(policyChange);
  const disabled = confirm();
  service.updateSettings({ trainingExportEnabled: false });
  assert.equal(service.exportJsonl(disabled).code, 'TRAINING_EXPORT_DISABLED');
  service.updateSettings({ trainingExportEnabled: true });
  refuse(disabled);
  const changedMask = confirm();
  service.updateSettings({ pathMaskMode: 'relative' });
  refuse(changedMask);
  const expired = confirm();
  const now = Date.now;
  try {
    Date.now = () => now() + 60 * 60 * 1000;
    refuse(expired);
  } finally {
    Date.now = now;
  }
});

await test('21y. Worker API requires a separate recheck, a current ticket and the server policy', async () => {
  const { service, rule } = workerFixture();
  const request = async (method, review, body) => {
    const endpoint = '/api/trajectory/export' + (review ? '/review' : '');
    const res = {
      setHeader(name, value) { if (name === 'Cache-Control') this.cache = value; },
      writeHead(status, headers) { Object.assign(this, { status, headers }); },
      end(payload) { this.payload = payload; },
    };
    await trajectoryRoute({}, res, null, endpoint, method, {
      trajectory: service, readJson: async () => body,
      sendJson(response, status, result) { Object.assign(response, { status, result }); },
    });
    return res;
  };
  for (const review of [true, false]) {
    const spoof = await request('POST', review, { ...workerOptions, overrides: [rule] });
    assert.equal(spoof.status, 400);
    assert.ok(!spoof.payload && !spoof.result.workerPathReview);
  }
  const blocked = await request('POST', false, workerOptions);
  assert.equal(blocked.status, 422);
  assert.equal(blocked.cache, 'no-store');
  assert.ok(!blocked.payload && !JSON.stringify(blocked.result).includes(blockedWorkerText));
  const retry = { ...workerOptions, workerPathTicket: blocked.result.workerPathReview.ticket };
  const recheck = await request('POST', true, retry);
  assert.equal(recheck.status, 200);
  assert.equal(recheck.cache, 'no-store');
  const save = { ...workerOptions, workerPathTicket: recheck.result.workerPathReview.ticket };
  assert.equal((await request('POST', false, retry)).status, 422);
  const out = await request('POST', false, save);
  assert.equal(out.status, 200);
  assert.equal(out.headers['X-Worker-Path-Excluded'], '1');
  assert.equal(out.headers['X-Trajectory-Count'], '1');
  assert.equal(out.headers['X-Trajectory-Lines'], '1');
  assert.equal(JSON.parse(out.payload).trajectory_id, 'case_0_keep');
  const replay = await request('POST', false, save);
  assert.ok(replay.status === 422 && !replay.payload);
  const next = await request('POST', true, workerOptions);
  const cancel = { workerPathTicket: next.result.workerPathReview.ticket };
  assert.equal((await request('DELETE', true, cancel)).status, 200);
  const afterCancel = await request('POST', true, { ...workerOptions, ...cancel });
  assert.ok(afterCancel.result.blocked && !afterCancel.result.workerPathReview);
});

await test('21z. Worker credentials following a control character block both review and the detail view', async () => {
  const { service, rows, make } = workerFixture();
  for (const separator of ['\n', '\t', '\r', '\u0001']) {
    const t = make('guarded_worker', 'prefix' + separator + FAKE_OPENAI);
    service.storage.get = () => t;
    const detail = service.getItem(t.trajectory_id);
    assert.ok(detail.audit.hasCritical && !JSON.stringify(detail).includes(FAKE_OPENAI));
    rows[1] = t;
    const review = service.reviewExport(workerOptions);
    assert.ok(review.blocked && !review.workerPathReview && !review.samples.length);
    assert.ok(review.criticalWarnings.some(w => w.kind === 'openai_key'));
    const blocked = service.exportJsonl(workerOptions);
    assert.ok(blocked.blocked && !blocked.workerPathReview && !blocked.jsonl);
  }
});

await test('21aa. Worker review excludes a whole record even for a metadata-only path and preserves other warnings', async () => {
  const { service, rows, make, offer } = workerFixture(0, 0);
  const hidden = make('hidden_metadata', 'Not for export');
  hidden.metadata = { ...hidden.metadata, note: blockedWorkerText };
  rows.push(hidden);
  for (let i = 0; i < 41; i++) rows.push(make('warning_' + i, 'https://synthetic.invalid'));
  for (const pathMaskMode of ['randomized', 'normalized', 'relative']) {
    service.updateSettings({ pathMaskMode });
    const checked = service.reviewExport(offer());
    assert.deepEqual([checked.excludedByPathCount, checked.matchedCount, checked.criticalCount, checked.warningCount],
      [1, 41, 0, 41]);
    assert.ok(!checked.clean && checked.warnings.length === 25 && checked.warnings.every(w => w.kind === 'external_url'));
    const saved = service.exportJsonl({ ...workerOptions, workerPathTicket: checked.workerPathReview.ticket });
    assert.ok(saved.ok && saved.lineCount === 41 && !saved.jsonl.includes('hidden_metadata') && !saved.jsonl.includes('Not for export'));
  }
});

await test('Audit 275 round 4: property references and calls before secret array elements', () => {
  const masker = new TrajectoryMasker({ noHostContext: true });
  const marker = ['unit', 'suffix'].join('');
  for (const first of ['env.PW', 'process.env.PW', 'getPwd()']) {
    const raw = 'log: {"password": [' + first + ', "' + marker + '"]}';
    const out = masker.maskText(raw);
    assert.ok(!out.includes(marker) && !out.includes(first));
    assert.ok(!masker.validateMasked(raw).ok && auditTrajectory({ raw }).hasCritical);
    assert.ok(masker.validateMasked(out).ok && !auditTrajectory({ out }).hasCritical);
    const { password } = JSON.parse(out.slice('log: '.length));
    assert.equal(password.length, 2);
    assert.ok(password.every(item => /^<SECRET_PASSWORD_\d+>$/.test(item)));
  }
  const safe = 'password: [secret], "next": "keep"';
  assert.equal(masker.maskText(safe), safe);
  assert.ok(masker.validateMasked(safe).ok && !auditTrajectory({ safe }).hasCritical);
});

await test('Audit 275 round 3: array suffixes, identifier lists and quoted cookie boundaries', () => {
  const masker = new TrajectoryMasker({ noHostContext: true });
  const marker = ['unit', 'suffix'].join('');
  const cookie = 'Cookie: [secret]" ; sid=' + marker;
  const cases = [
    ...['[null]', '[123]', '["a"]', '[[null]]', '[envPass, "a"]'].map(prefix => 'password: ' + prefix + marker),
    ...['envPass', 'bar', 'envPass \t'].map(id => 'log: {"password": [' + id + ', "' + marker + '"]}'),
    cookie, 'log: ' + JSON.stringify({ x: cookie }),
  ];
  for (const [i, raw] of cases.entries()) {
    const out = masker.maskText(raw);
    assert.ok(!out.includes(marker) && !out.includes('envPass'), 'mask all parts ' + i);
    assert.ok(!masker.validateMasked(raw).ok && auditTrajectory({ raw }).hasCritical, 'detect ' + i);
    assert.ok(masker.validateMasked(out).ok && !auditTrajectory({ out }).hasCritical, 'accept ' + i);
  }
  const list = '{"password":[envPass, "' + marker + '"], "next":"keep"}';
  const masked = JSON.parse(masker.maskText(list));
  assert.equal(masked.next, 'keep');
  assert.equal(masked.password.length, 2);
  assert.ok(masked.password.every(item => /^<SECRET_PASSWORD_\d+>$/.test(item)));
  for (const safe of ['password: [null]', 'password: [secret]', 'password: ["[secret]"]',
    '{"x":"Cookie: [secret]" \t, "next":true}', '{"x":"Cookie: [secret]"  }']) {
    assert.equal(masker.maskText(safe), safe);
    assert.ok(masker.validateMasked(safe).ok && !auditTrajectory({ safe }).hasCritical);
  }
});

await test('Audit 275 round 2: Unicode quote widths, cookie boundaries and secret arrays', () => {
  const masker = new TrajectoryMasker({ noHostContext: true });
  const marker = ['unit', 'suffix'].join('');
  const quote = '\\u0022';
  const cookie = 'Cookie: [secret]"; sid=' + marker;
  const cases = [
    ...[' ', ',', ';', '\n', '\\n'].map(sep => 'log: {"password": ' + quote + 'a\\' + quote + sep + marker + quote + '}'),
    cookie, 'log: ' + JSON.stringify({ x: cookie }),
    'log: {"password"\\u0009: "' + marker + '"}',
    'log: {"password"\\u000a:\\u000a"' + marker + '"}',
    'log: {"password":\\u000d\\u000a"' + marker + '"}',
    'log: {"password": ["' + marker + '"]}', "log: {'password': ['" + marker + "']}",
    'log: {"password": [123456, "' + marker + '"]}',
  ];
  for (const [i, raw] of cases.entries()) {
    const out = masker.maskText(raw);
    assert.ok(!out.includes(marker) && !out.includes('123456'), 'mask ' + i);
    assert.ok(!masker.validateMasked(raw).ok && auditTrajectory({ raw }).hasCritical, 'reject ' + i);
    assert.ok(masker.validateMasked(out).ok && !auditTrajectory({ out }).hasCritical, 'accept ' + i);
  }
  const safe = { password: [null, true, false, '', '[secret]', '<SECRET_ENV_1>', [], { type: 'string' }] };
  assert.deepEqual(masker.maskValue(safe), safe);
  for (const text of [JSON.stringify(safe), '{"password":[]}', '{"password":[{"type":"string"}]}',
    'Cookie: [secret]\n'.repeat(10000), JSON.stringify({ x: 'Cookie: [secret]', next: true })]) {
    assert.ok(masker.maskText(text) === text && masker.validateMasked(text).ok);
  }
  const mixed = { password: [marker, 123456, { label: 'keep', token: marker }, [marker], ...safe.password], next: 'keep' };
  assert.ok(!masker.validateMasked(mixed).ok);
  const json = JSON.stringify(mixed);
  for (const masked of [masker.maskValue(mixed), JSON.parse(masker.maskText(json)),
    JSON.parse(JSON.parse(masker.maskText(JSON.stringify(json))))]) {
    const text = JSON.stringify(masked);
    assert.ok(!text.includes(marker) && !text.includes('123456') && masker.validateMasked(masked).ok);
    assert.equal(masked.next, 'keep');
    assert.equal(masked.password[2].label, 'keep');
    assert.deepEqual(masked.password.slice(4), safe.password);
  }
});

await test('Audit 275: field boundaries survive serialization and partial redactions', () => {
  const masker = new TrajectoryMasker({ noHostContext: true });
  const marker = ['unit', 'tail'].join('');
  const cases = [
    ...['[secret]', '[REDACTED_PASSWORD]', '[foo]', '<SECRET_ENV_1>'].map(p => 'password: ' + p + marker),
    'PASSWORD=[REDACTED_PASSWORD]' + marker, 'password: [REDACTED_' + marker + ']',
    'Cookie: [secret]; sid=' + marker, 'Cookie: "a=b"; sid=' + marker,
    'log: {"\\u0070assword": "' + marker + '"}', 'log: {"password"\\u003a "' + marker + '"}',
    'password\\u003d' + marker, 'secret: ' + marker, 'clientSecret: ' + marker, 'signing_key=' + marker,
  ];
  for (const q of ['"', "'", '\x60']) {
    const escaped = '\\u00' + q.charCodeAt(0).toString(16);
    cases.push('log: {"password": ' + escaped + marker + escaped + '}');
    cases.push('password = ' + q.repeat(3) + 'line\n' + marker + q.repeat(3));
    cases.push('password=' + q + '<SECRET_PASSWORD_1>' + q + marker + q);
    const cmd = 'echo password=' + q + 'a\\' + q + marker + q;
    cases.push('log: ' + JSON.stringify({ cmd }), JSON.stringify(JSON.stringify({ cmd })));
  }
  for (const [index, raw] of cases.entries()) {
    const out = masker.maskText(raw);
    assert.ok(!out.includes(marker), 'field ' + index);
    assert.ok(!masker.validateMasked(raw).ok && auditTrajectory({ raw }).hasCritical, 'detect ' + index);
    assert.ok(masker.validateMasked(out).ok && !auditTrajectory({ out }).hasCritical, 'clean ' + index);
  }
  for (const raw of ['password=ab', 'pwd: 12', 'log: {"password": 123456}']) {
    assert.ok(!masker.validateMasked(raw).ok && masker.maskText(raw).includes('<SECRET_'));
  }
  const numeric = JSON.stringify({ password: 123456, count: 7 });
  assert.equal(JSON.parse(masker.maskText(numeric)).count, 7);
  for (let depth = 0; depth <= MAX_MASK_DEPTH; depth++) {
    assert.match(masker.maskValue({ password: 123456 }, '', depth).password, /^<SECRET_ENV_\d+>$/);
  }
  for (const key of ['passphrase', 'passcode', 'db_pass', 'dbPass', 'master_key', 'masterKey',
    'encryption_key', 'encryptionKey', 'service_key', 'serviceKey', 'password_hash', 'passwordHash']) {
    const raw = { [key]: marker };
    assert.ok(!masker.validateMasked(raw).ok && !masker.maskText(JSON.stringify(raw)).includes(marker), key);
    assert.match(masker.maskValue(raw)[key], /^<SECRET_ENV_\d+>$/);
  }
  for (const value of [null, false, true, '', undefined]) {
    assert.deepEqual(masker.maskValue({ password: value }), { password: value });
    const safe = 'password: ' + (JSON.stringify(value) ?? 'undefined');
    assert.equal(masker.maskText(safe), safe);
    assert.ok(masker.validateMasked(safe).ok && !auditTrajectory({ safe }).hasCritical);
  }
});

await test('Nested and embedded JSON credentials are masked and independently audited', () => {
  const masker = new TrajectoryMasker({ noHostContext: true });
  const marker = ['boundary', 'fixture'].join('');
  for (let depth = MAX_MASK_DEPTH - 2; depth <= MAX_MASK_DEPTH + 3; depth++) {
    let payload = { password: marker, secret: marker + ' tail' };
    for (let layers = 1; layers <= 3; layers++) {
      payload = JSON.stringify(payload);
      let raw = payload;
      for (let i = 0; i < depth; i++) raw = { payload: raw };
      const label = 'depth ' + depth + ', layers ' + layers;
      assert.ok(!masker.validateMasked(raw).ok, label);
      const masked = masker.maskValue(raw);
      assert.ok(!JSON.stringify(masked).includes(marker), label);
      assert.ok(masker.validateMasked(masked).ok, label);
    }
  }
  assert.equal(masker.maskValue('opaque', 'payload', MAX_MASK_DEPTH + 1), REDACTED_MAX_DEPTH);
  for (const key of ['password', 'passwd', 'pwd', 'secret', 'token', 'api_key', 'clientSecret', 'access_token', 'secret_key', 'authKey', 'jwt']) {
    for (const value of [marker.slice(0, 2), marker.slice(0, 4), marker.slice(0, 5), 'a "quoted" ' + marker + '\\']) {
      const json = JSON.stringify({ [key]: value, next: 'keep' });
      const escaped = JSON.stringify(json).slice(1, -1);
      for (const raw of [json, 'log: ' + json, 'body=' + escaped, JSON.stringify(escaped), "{'" + key + "':'" + value.slice(0, 2) + "'}"]) {
        const masked = masker.maskText(raw);
        assert.ok(!masker.validateMasked(raw).ok && auditTrajectory({ raw }).hasCritical, key);
        assert.ok(masker.validateMasked(masked).ok && !auditTrajectory({ masked }).hasCritical, key);
        assert.ok(masked.includes('<SECRET_') && !masked.includes('quoted'), key);
        assert.equal(masker.maskText(masked), masked);
      }
      assert.equal(JSON.parse(masker.maskText(json)).next, 'keep');
      assert.match(masker.maskValue({ [key]: value })[key], /^<SECRET_ENV_\d+>$/);
    }
  }
  for (const safe of ['PASSWORD=[secret]', 'password: [REDACTED_PASSWORD]', 'count the tokens', 'token: string']) {
    assert.equal(masker.maskText(safe), safe);
    assert.ok(masker.validateMasked(safe).ok);
  }
  for (const safe of [{ password: '[REDACTED_PASSWORD]', token: '[secret]' },
    { properties: { password: { type: 'string' }, token: { type: 'string' } }, required: ['password'] }]) {
    const text = JSON.stringify(safe);
    assert.equal(masker.maskText(text), text);
    assert.deepEqual(masker.maskValue(safe), safe);
    assert.ok(masker.validateMasked(text).ok && !auditTrajectory(safe).hasCritical);
  }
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

// ── History context: earlier assistant / tool messages are kept, never trainable ─────────────────────────────
const historyInput = (extra = {}) => ({
  sessionId: 's-history',
  workspace: '/home/dev/app',
  model: { provider: 'ollama', model: 'qwen2.5-coder' },
  ...extra,
});

await test('H1. earlier assistant / tool messages are kept in order and only this turn is loss_mask_eligible', () => {
  const trace = normalizeTrajectory(historyInput({
    inputMessages: [
      { role: 'user', content: 'first question' },
      { role: 'assistant', content: null, tool_calls: [{ id: 'old_1', type: 'function', function: { name: 'read_file', arguments: '{"path":"a.js"}' } }] },
      { role: 'tool', tool_call_id: 'old_1', name: 'read_file', content: 'file a' },
      { role: 'assistant', content: 'first answer' },
      { role: 'user', content: 'second question' },
      { role: 'assistant', content: 'second answer' },
      { role: 'user', content: 'third question (this turn)' },
    ],
    events: [{ type: 'text.delta', text: 'third answer' }, { type: 'turn.end' }],
  }));
  const roles = trace.messages.map((m) => m.role);
  assert.deepEqual(roles, ['user', 'assistant', 'tool', 'assistant', 'user', 'assistant', 'user', 'assistant']);
  for (let i = 1; i < roles.length; i++) assert.ok(!(roles[i] === 'user' && roles[i - 1] === 'user'), 'no user -> user in this history');
  const eligible = trace.messages.filter((m) => m.loss_mask_eligible);
  assert.equal(eligible.length, 1, 'only this turn\'s assistant output is trainable');
  assert.equal(eligible[0].content, 'third answer');
  assert.equal(eligible[0], trace.messages[trace.messages.length - 1]);
  for (const m of trace.messages.slice(0, -1)) assert.equal(m.is_model_output, false, 'earlier ' + m.role + ' is context');
  const call = trace.messages[1].tool_calls[0];
  assert.equal(call.id, 'old_1');
  assert.equal(trace.messages[2].tool_call_id, 'old_1');
  assert.equal(trace.metadata.history_format, 2);
  assert.equal(trace.metadata.token_estimates.assistant_turns, 4);
});

await test('H2. harness history (user + assistant text only) interleaves; a turn without events trains nothing', () => {
  const inputMessages = [
    { role: 'user', content: 'q1' }, { role: 'assistant', content: 'a1' },
    { role: 'user', content: 'q2' }, { role: 'assistant', content: 'a2' },
    { role: 'user', content: 'q3' },
  ];
  const trace = normalizeTrajectory(historyInput({ inputMessages, events: [{ type: 'text.delta', text: 'a3' }] }));
  assert.deepEqual(trace.messages.map((m) => m.role), ['user', 'assistant', 'user', 'assistant', 'user', 'assistant']);
  assert.deepEqual(trace.messages.map((m) => m.loss_mask_eligible), [false, false, false, false, false, true]);
  const none = normalizeTrajectory(historyInput({ inputMessages, events: [] }));
  assert.equal(none.messages.filter((m) => m.loss_mask_eligible).length, 0, 'no events: earlier answers are not trained again');
});

await test('H3. tool_call_id pairing: a call without a result and a result without a call are dropped; ids stay unique', () => {
  const trace = normalizeTrajectory(historyInput({
    inputMessages: [
      { role: 'user', content: 'go' },
      { role: 'assistant', content: 'working', tool_calls: [
        { id: 'dup', type: 'function', function: { name: 'read_file', arguments: '{"path":"x.js"}' } },
        { id: 'lost', type: 'function', function: { name: 'read_file', arguments: '{"path":"y.js"}' } },
      ] },
      { role: 'tool', tool_call_id: 'dup', name: 'read_file', content: 'x body' },
      { role: 'tool', tool_call_id: 'ghost', name: 'read_file', content: 'orphan result' },
      { role: 'user', content: 'again' },
    ],
    events: [
      { type: 'tool.call', id: 'dup', name: 'read_file', args: '{"path":"z.js"}' },
      { type: 'tool.result', id: 'dup', ok: true, output: 'z body' },
      { type: 'text.delta', text: 'done' },
    ],
  }));
  const ctxAssistant = trace.messages.find((m) => m.role === 'assistant' && !m.loss_mask_eligible);
  assert.equal(ctxAssistant.tool_calls.length, 1, 'the call without a result is dropped');
  assert.notEqual(ctxAssistant.tool_calls[0].id, 'dup', 'the context id is renamed away from this turn\'s id');
  const toolMsgs = trace.messages.filter((m) => m.role === 'tool');
  assert.equal(toolMsgs.length, 2, 'the orphan result is dropped');
  assert.ok(!trace.messages.some((m) => m.content === 'orphan result'));
  const all = new Set();
  for (const m of trace.messages) for (const c of m.tool_calls || []) { assert.ok(!all.has(c.id), 'call id unique: ' + c.id); all.add(c.id); }
  for (const t of toolMsgs) assert.ok(all.has(t.tool_call_id), 'every tool result has its call');
});

await test('H4. repeated identical user text is kept once; earlier results of key files stay hidden', () => {
  const trace = normalizeTrajectory(historyInput({
    inputMessages: [
      { role: 'user', content: 'same' }, { role: 'user', content: 'same' }, { role: 'user', content: 'same' },
      { role: 'assistant', content: null, tool_calls: [{ id: 's1', type: 'function', function: { name: 'read_file', arguments: '{"path":"/home/dev/app/.env"}' } }] },
      { role: 'tool', tool_call_id: 's1', name: 'read_file', content: 'API_TOKEN=plain-text-value-123' },
      { role: 'user', content: 'now' },
    ],
    events: [{ type: 'text.delta', text: 'ok' }],
  }));
  assert.equal(trace.messages.filter((m) => m.content === 'same').length, 1);
  const tool = trace.messages.find((m) => m.role === 'tool');
  assert.ok(tool && !String(tool.content).includes('plain-text-value-123'), 'a key file\'s earlier result is excluded');
});

await test('H5. openai_messages export: loss_mask follows eligibility and has no user -> user run of earlier history', () => {
  const trace = normalizeTrajectory(historyInput({
    inputMessages: [
      { role: 'user', content: 'q1' }, { role: 'assistant', content: 'a1' },
      { role: 'user', content: 'q2' },
    ],
    events: [{ type: 'text.delta', text: 'a2' }],
  }));
  const [rec] = formatTrajectoryRecords(trace, 'openai_messages');
  assert.deepEqual(rec.loss_mask, [false, false, false, true]);
  assert.equal(rec.messages.length, rec.loss_mask.length);
});

await test('H6. legacy traces (no history_format) with a long user-only run are cut in memory on export', () => {
  const mk = (n, meta = {}) => ({
    trajectory_id: 'traj_legacy_hist', schema_version: '2.0.0', metadata: meta,
    messages: [
      ...Array.from({ length: n }, (_, i) => ({ role: 'user', content: 'old ' + i })),
      { role: 'assistant', content: 'now', loss_mask_eligible: true, is_model_output: true },
    ],
  });
  const legacy = mk(40);
  const before = JSON.stringify(legacy);
  const fixed = repairLegacyHistory(legacy);
  assert.equal(JSON.stringify(legacy), before, 'the input is never changed');
  assert.deepEqual(fixed.messages.map((m) => m.content), ['old 39', 'now']);
  assert.equal(fixed.metadata.history_repaired.dropped_user_messages, 39);
  const small = mk(3);
  assert.equal(repairLegacyHistory(small), small, 'a short run is left alone');
  const stamped = mk(40, { history_format: 2 });
  assert.equal(repairLegacyHistory(stamped), stamped, 'a trace with history_format 2 is left alone');
});

// ── Tool definitions ──────────────────────────────────────────────────────────────────────────────────────
await test('T1. own loop: standard tools + extra tools + ask_user are listed as OpenAI function defs with JSON Schema', () => {
  const extra = [{ def: { type: 'function', function: { name: 'extra_probe', description: 'extra', parameters: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] } } }, run: () => ({}) }];
  const defs = ownLoopToolDefs({ workspace: '', extraTools: extra, ask: () => ({}), equipKit: null, swarmTools: null, crunchSh: false });
  const names = defs.map((d) => d.function.name);
  for (const n of ['read_file', 'write_file', 'edit_file', 'run_command', 'extra_probe', 'ask_user']) assert.ok(names.includes(n), 'has ' + n);
  assert.equal(new Set(names).size, names.length, 'names unique');
  const read = defs.find((d) => d.function.name === 'read_file');
  assert.equal(read.type, 'function');
  assert.equal(read.function.parameters.type, 'object');
  assert.ok(Array.isArray(read.function.parameters.required) && read.function.parameters.required.length, 'required is kept');
  assert.deepEqual(defs.find((d) => d.function.name === 'extra_probe').function.parameters.required, ['q']);
  const swarmCmd = { type: 'function', function: { name: 'run_command', description: 'swarm run', parameters: { type: 'object', properties: { command: { type: 'string' }, background: { type: 'boolean' } }, required: ['command'] } } };
  const swarm = ownLoopToolDefs({ workspace: '', swarmTools: { commandDef: swarmCmd }, crunchSh: false });
  assert.equal(swarm.find((d) => d.function.name === 'run_command').function.description, 'swarm run', 'a Swarm agent\'s own run_command');
});

await test('T2. harness: only the Crunch Code MCP servers connected for the turn are listed, named mcp__<server>__<tool>', () => {
  const all = harnessToolDefs({ ids: ['crunch', 'crunch-sh', 'crunch-mouse', 'crunch-search', 'some-equipment'] });
  const names = all.map((d) => d.function.name);
  assert.ok(names.includes('mcp__crunch-sh__run'));
  assert.ok(names.includes('mcp__crunch-sh__run_batch'));
  assert.ok(names.includes('mcp__crunch-sh__session'));
  assert.ok(names.some((n) => n.startsWith('mcp__crunch-mouse__')));
  assert.ok(names.includes('mcp__crunch-search__search'));
  assert.ok(names.includes('mcp__crunch__session_send') || names.some((n) => n.startsWith('mcp__crunch__')), 'GameMaster tools');
  assert.ok(!names.some((n) => n.includes('some-equipment')), 'equipment is not listed');
  const run = all.find((d) => d.function.name === 'mcp__crunch-sh__run');
  assert.deepEqual(run.function.parameters.required, ['cmd']);
  assert.equal(run.function.parameters.properties.cmd.type, 'string');
  const only = harnessToolDefs({ ids: ['crunch-sh'] }).map((d) => d.function.name);
  assert.ok(only.length && only.every((n) => n.startsWith('mcp__crunch-sh__')), 'a turn without the others lists only crunch-sh');
  const swarm = harnessToolDefs({ ids: ['crunch'], swarm: true }).map((d) => d.function.name);
  assert.ok(swarm.includes('mcp__crunch__swarm_board'));
  assert.ok(!swarm.includes('mcp__crunch__session_send'), 'a Swarm agent does not get GameMaster tools');
  assert.deepEqual(harnessToolDefs({ ids: [] }), []);
});

await test('T3. the tools reach the saved trace; setTools after start; toolDefinitions:false gives []; secrets and paths are masked', async () => {
  const dataDir = makeTempDataDir('tools');
  const storage = new TrajectoryStorage({ dataDir });
  storage.updateConfig({ enabled: true });
  const collector = new TrajectoryCollector({ storage, dataDirs: [dataDir] });
  const defs = harnessToolDefs({ ids: ['crunch-sh'] });
  const id = collector.startCapture({
    sessionId: 's-tools', workspace: '/home/dev/app', model: { provider: 'harness', harness: 'claude-code', model: 'claude-sonnet-4-6' },
    inputMessages: [{ role: 'user', content: 'hi' }], tools: [],
  });
  collector.setTools(id, [...defs, { type: 'function', function: { name: 'leaky', description: 'see C:\\Users\\alice\\proj for ' + FAKE_ANTHROPIC, parameters: { type: 'object', properties: {} } } }]);
  collector.recordEvent(id, { type: 'text.delta', text: 'hello' });
  collector.finishCapture(id, {});
  await collector.flush();
  const raw = fs.readFileSync(storage.recordPath(id), 'utf8');
  assert.equal(raw.includes(FAKE_ANTHROPIC), false, 'a secret in a tool description is masked');
  assert.equal(raw.includes('C:\\\\Users\\\\alice'), false, 'a user path in a tool description is masked');
  const saved = storage.get(id);
  const names = saved.tools.map((t) => t.function.name);
  assert.ok(names.includes('mcp__crunch-sh__run'), 'tools are saved');
  assert.deepEqual(saved.tools.find((t) => t.function.name === 'mcp__crunch-sh__run').function.parameters.required, ['cmd']);

  const dataDir2 = makeTempDataDir('tools-off');
  const storage2 = new TrajectoryStorage({ dataDir: dataDir2 });
  storage2.updateConfig({ enabled: true, targets: { toolDefinitions: false } });
  const collector2 = new TrajectoryCollector({ storage: storage2, dataDirs: [dataDir2] });
  const id2 = collector2.startCapture({
    sessionId: 's-tools2', workspace: '/home/dev/app', model: { provider: 'harness', harness: 'claude-code', model: 'claude-sonnet-4-6' },
    inputMessages: [{ role: 'user', content: 'hi' }], tools: defs,
  });
  collector2.setTools(id2, defs);
  collector2.recordEvent(id2, { type: 'text.delta', text: 'hello' });
  collector2.finishCapture(id2, {});
  await collector2.flush();
  assert.deepEqual(storage2.get(id2).tools, [], 'toolDefinitions:false keeps tools empty');
});

await test('T4. normalizeToolDefs path: duplicates dropped, long descriptions kept up to the cap', () => {
  const long = 'd'.repeat(1500);
  const trace = normalizeTrajectory({
    sessionId: 's-t4', workspace: '/home/dev/app', model: { provider: 'ollama', model: 'qwen2.5-coder' },
    inputMessages: [{ role: 'user', content: 'x' }], events: [{ type: 'text.delta', text: 'y' }],
    tools: [
      { type: 'function', function: { name: 'a', description: long, parameters: { type: 'object', properties: { p: { type: 'string' } }, required: ['p'] } } },
      { type: 'function', function: { name: 'a', description: 'dup', parameters: { type: 'object', properties: {} } } },
    ],
  });
  assert.equal(trace.tools.length, 1);
  assert.equal(trace.tools[0].function.description.length, 1500);
  assert.deepEqual(trace.tools[0].function.parameters.required, ['p']);
});

// ── Test O1: Multi-outcome filter works in debug & training review/export and storage.list ──
await test('O1. Multi-outcome filter (comma-separated, array, empty=all) works in debug/training review, export, and list', async () => {
  const dataDir = makeTempDataDir('multi-outcome');
  writeOverrides(dataDir, [{
    match: { model_provider: 'ollama', model_name: 'qwen2.5-coder:32b' },
    training_allowed: true,
    custom_agreement: makeValidAgreement('AGR-OUTCOME-01'),
  }]);
  const svc = createTrajectoryService({ dataDir });
  svc.updateSettings({ enabled: true, trainingExportEnabled: true });

  const makeRec = (id, status) => {
    const base = normalizeTrajectory({
      sessionId: `s-${id}`,
      workspace: '/home/dev/proj',
      model: { provider: 'ollama', model: 'qwen2.5-coder:32b' },
      dataDir,
      inputMessages: [{ role: 'user', content: `Task ${id}` }],
      events: [{ type: 'text.delta', text: `Reply ${id}` }, { type: 'turn.end' }],
    });
    base.trajectory_id = id;
    base.outcome = { status, completion_state: 'complete', verified: status === 'success' };
    return base;
  };

  const outcomes = ['success', 'partial_success', 'failed', 'interrupted', 'unverified'];
  for (const st of outcomes) {
    await svc.storage.appendRecord(`traj_oc_${st}`, { record_type: 'complete', trajectory: makeRec(`traj_oc_${st}`, st) });
  }

  // Empty outcome -> all 5
  assert.equal(svc.list({ outcome: '' }).total, 5);
  assert.equal(svc.reviewExport({ exportMode: 'debug', format: 'debug_trace', outcome: '' }).matchedCount, 5);
  assert.equal(svc.reviewExport({ exportMode: 'training', format: 'full', outcome: '' }).matchedCount, 5);

  // Comma-separated multi-outcome -> exact subset
  const dbgRev = svc.reviewExport({ exportMode: 'debug', format: 'debug_trace', outcome: 'success,partial_success' });
  assert.equal(dbgRev.matchedCount, 2);
  const dbgExp = svc.exportJsonl({ exportMode: 'debug', format: 'debug_trace', outcome: 'success,partial_success' });
  assert.equal(dbgExp.blocked, false);
  assert.equal(dbgExp.trajectoryCount, 2);
  const dbgOutcomes = dbgExp.jsonl.trim().split('\n').map((l) => JSON.parse(l).outcome.status).sort();
  assert.deepEqual(dbgOutcomes, ['partial_success', 'success']);

  // Array multi-outcome in training mode
  const trRev = svc.reviewExport({ exportMode: 'training', format: 'full', outcome: ['failed', 'interrupted', 'unverified'] });
  assert.equal(trRev.matchedCount, 3);
  const trExp = svc.exportJsonl({ exportMode: 'training', format: 'full', outcome: 'failed,interrupted' });
  assert.equal(trExp.blocked, false);
  assert.equal(trExp.trajectoryCount, 2);
  const trOutcomes = trExp.jsonl.trim().split('\n').map((l) => JSON.parse(l).outcome.status).sort();
  assert.deepEqual(trOutcomes, ['failed', 'interrupted']);

  // storage.list also accepts comma-separated and array outcome
  assert.equal(svc.list({ outcome: 'success,failed' }).total, 2);
  assert.equal(svc.list({ outcome: ['partial_success', 'unverified'] }).total, 2);
});

// ── Test C1: Summary cache consistency & invalidation (add, delete, modify, override change, overview route) ──
await test('C1. Summary cache reflects add/modify/delete/override changes and /api/trajectory/overview matches individual endpoints', async () => {
  const dataDir = makeTempDataDir('cache-invalidation');
  const svc = createTrajectoryService({ dataDir });
  svc.updateSettings({ enabled: true, trainingExportEnabled: true });

  const writeComplete = async (id, status, tokens = 100) => {
    const t = normalizeTrajectory({
      sessionId: `s-${id}`,
      workspace: '/home/dev/proj',
      model: { provider: 'ollama', model: 'qwen2.5-coder:32b' },
      inputMessages: [{ role: 'user', content: `Prompt ${id}` }],
      events: [{ type: 'text.delta', text: `Answer ${id}` }, { type: 'turn.end' }],
    });
    t.trajectory_id = id;
    t.outcome = { status, completion_state: 'complete', verified: status === 'success' };
    t.metadata.token_estimates = { recorded: tokens, model_generated: Math.floor(tokens / 2), training_eligible: 0, assistant_turns: 1, tool_calls: 0 };
    for (const m of t.messages) {
      if (m.origin) delete m.origin.derived_from_restricted;
    }
    t.metadata.provenance = {
      status: 'verified',
      participants: [{ role: 'solo', provider: 'ollama', harness: 'crunch-loop', model: 'qwen2.5-coder:32b' }],
      has_mixed_models: false,
      has_restricted_upstream: false,
    };
    await svc.storage.appendRecord(id, { record_type: 'start', schema_version: SCHEMA_VERSION, trajectory_id: id, started_at: t.metadata.created_at });
    await svc.storage.appendRecord(id, { record_type: 'complete', trajectory: t });
  };

  await writeComplete('traj_cache_01', 'success', 200);
  await writeComplete('traj_cache_02', 'failed', 300);

  // Initial load populates cache; second load hits cache with identical results
  const s1 = svc.getStats();
  const l1 = svc.list({ limit: 30 });
  const ov1 = svc.getOverview({ limit: 30 });
  assert.equal(s1.trajectoryCount, 2);
  assert.equal(s1.trainingEligibleCount, 0);
  assert.equal(s1.recordedTokens, 500);
  assert.deepEqual(ov1.stats, s1);
  assert.deepEqual(ov1.list, l1);

  // Override file added -> cache must invalidate and re-evaluate training eligibility immediately
  writeOverrides(dataDir, [{
    match: { model_provider: 'ollama', model_name: 'qwen2.5-coder:32b' },
    training_allowed: true,
    custom_agreement: makeValidAgreement('AGR-CACHE-01'),
  }]);
  const sOv = svc.getStats();
  const lOv = svc.list({ limit: 30 });
  assert.equal(sOv.trainingEligibleCount, 2, 'override addition must invalidate cached policy evaluation');
  assert.equal(sOv.trainingEligibleTokens, 250);
  assert.equal(lOv.items.every((it) => it.training_allowed === true), true);

  // Override file removed -> reverts to fail-closed immediately
  fs.unlinkSync(path.join(dataDir, OVERRIDES_FILENAME));
  const sNoOv = svc.getStats();
  assert.equal(sNoOv.trainingEligibleCount, 0, 'override removal must invalidate cached policy evaluation');
  assert.equal(sNoOv.trainingEligibleTokens, 0);

  // Add new trace -> reflected immediately
  await writeComplete('traj_cache_03', 'partial_success', 400);
  assert.equal(svc.getStats().trajectoryCount, 3);
  assert.equal(svc.getStats().recordedTokens, 900);

  // Delete one trace -> reflected immediately
  assert.equal(svc.deleteItem('traj_cache_02'), true);
  assert.equal(svc.getStats().trajectoryCount, 2);
  assert.equal(svc.list({ limit: 30 }).total, 2);

  // External file removal -> reflected immediately
  fs.unlinkSync(svc.storage.recordPath('traj_cache_03'));
  assert.equal(svc.getStats().trajectoryCount, 1);

  // Verify GET /api/trajectory/overview HTTP route
  const srv = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const sendJson = (r, code, data) => {
      r.writeHead(code, { 'Content-Type': 'application/json' });
      r.end(JSON.stringify(data));
    };
    const readJson = async () => ({});
    const out = await trajectoryRoute(req, res, url, url.pathname, req.method, { trajectory: svc, readJson, sendJson });
    if (out === NEXT) sendJson(res, 404, { error: 'not found' });
  });
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  try {
    const { port } = srv.address();
    const { status, body } = await new Promise((resolve, reject) => {
      http.get(`http://127.0.0.1:${port}/api/trajectory/overview?limit=30`, (res) => {
        let buf = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { buf += c; });
        res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(buf) }));
      }).on('error', reject);
    });
    assert.equal(status, 200);
    assert.equal(body.stats.trajectoryCount, 1);
    assert.equal(body.list.total, 1);
    assert.equal(body.settingsView.config.enabled, true);
  } finally {
    await new Promise((resolve) => srv.close(resolve));
  }
});

// Clean up temporary test folder
fs.rmSync(baseTmp, { recursive: true, force: true });

console.log(`\ntrajectory-test: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
