// Automated tests for Crunch Code — Masked Trajectory Logging (Section 12).
// Covers all 11 specification test requirements + API route & retention/cap checks.
// Uses only temporary folders inside CRUNCH_SCRATCH (or an isolated temp dir); never calls real models/APIs.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { TrajectoryMasker, isSensitiveFilePath, auditTrajectory } from '../server/trajectory/masker.js';
import { normalizeTrajectory, SCHEMA_VERSION } from '../server/trajectory/normalizer.js';
import { TrajectoryStorage } from '../server/trajectory/storage.js';
import { TrajectoryCollector } from '../server/trajectory/collector.js';
import { reviewExport, exportJsonl, validateExportLine, EXPORT_FORMATS } from '../server/trajectory/exporter.js';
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

  // Verify zero raw secrets written anywhere on disk
  for (const leak of [FAKE_ANTHROPIC, FAKE_OPENAI, FAKE_GH, FAKE_EMAIL, runtimeSecret, 'PRIVATE KEY', 'mySecretBearerToken999', '192.168.10.42', 'topsecretpassword123', 'keyfile_secret_value_12345', 'C:\\Users\\alice']) {
    assert.equal(rawOnDisk.includes(leak), false, `raw secret or path must NOT appear on disk: ${leak}`);
  }

  // Same secret within trajectory maps to same placeholder
  const traj = storage.get(id);
  const userContent = traj.messages.find((m) => m.role === 'user').content;
  const thinkContent = traj.messages.find((m) => m.role === 'assistant').reasoning_content;
  const m1 = userContent.match(/<SECRET_API_KEY_\d+>/);
  const m2 = thinkContent.match(/<SECRET_API_KEY_\d+>/);
  assert.ok(m1 && m2 && m1[0] === m2[0], 'same secret must get consistent placeholder within trajectory');

  // Sensitive file contents excluded
  const toolMsgs = traj.messages.filter((m) => m.role === 'tool');
  assert.equal(toolMsgs[0].content, '[EXCLUDED_SENSITIVE_FILE_CONTENT]');
  assert.equal(toolMsgs[1].content, '[EXCLUDED_SENSITIVE_FILE_CONTENT]');

  // Verify keyfiles helper directly
  assert.equal(isSensitiveFilePath(path.join(dataDir, 'config.json'), [dataDir]), true);
  assert.equal(isSensitiveFilePath('/home/alice/project/.env', [dataDir]), true);
  assert.equal(isSensitiveFilePath('/home/alice/project/.env.example', [dataDir]), false);

  // Fail-closed test: force masking failure -> must NOT write file and must increment maskedDroppedCount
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
await test('6. Tool Call <-> Tool Result unique ID matching & parallel tool order preserved', async () => {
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

  const assistants = traj.messages.filter((m) => m.role === 'assistant');
  const tools = traj.messages.filter((m) => m.role === 'tool');

  assert.equal(assistants.length, 3);
  assert.deepEqual(assistants[0].tool_calls.map((c) => c.id), ['call_A', 'call_B'], 'parallel tool call order preserved');
  assert.deepEqual(tools.map((t) => t.tool_call_id), ['call_A', 'call_B', 'call_C'], 'tool results match IDs in order');
  assert.equal(traj.outcome.verified, true, 'verified by passing npm test');
  assert.equal(traj.outcome.status, 'success');
  assert.equal(traj.outcome.error_recoveries.length, 1);
  assert.equal(traj.outcome.error_recoveries[0].recovered, true);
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

  // Interleave events concurrently across all 3 agents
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
  assert.equal(JSON.stringify(w1T).includes('W2_BETA_MARKER'), false, 'worker 1 must not contain worker 2 events');
  assert.equal(JSON.stringify(w2T).includes('W1_ALPHA_MARKER'), false, 'worker 2 must not contain worker 1 events');
  assert.equal(JSON.stringify(gmT).includes('W1_ALPHA_MARKER'), false, 'GM must stay separate from worker 1');
  assert.ok(gmT.artifacts.gm_decisions.length >= 1, 'GM decisions recorded');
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

  // Start capture and checkpoint one masked message, then simulate process crash (no finishCapture!)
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
    trainable: true,
  });
  await collector.flush();

  // Simulate a half-written corrupted trailing line from sudden power loss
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

// ── Test 10: Exported JSONL validates across all 5 formats & filters ────
await test('10. Exported JSONL passes schema validation across all 5 formats, filters, and pre-export review', async () => {
  const dataDir = makeTempDataDir('export');
  const storage = new TrajectoryStorage({ dataDir });
  storage.updateConfig({ enabled: true });
  const collector = new TrajectoryCollector({ storage, dataDirs: [dataDir] });

  // 1. Verified worker trajectory with thinking & js file
  collector.captureCompletedTurn({
    sessionId: 's-w',
    taskId: 't-w',
    parentTaskId: 't-gm',
    agentRole: 'worker',
    workspace: '/home/dev/app',
    model: { provider: 'ollama', model: 'qwen2.5-coder' },
    inputMessages: [{ role: 'user', content: 'Fix app.js' }],
    events: [
      { type: 'thinking.delta', text: 'Analyzing app.js' },
      { type: 'tool.call', id: 'e1', name: 'edit_file', args: JSON.stringify({ file_path: 'src/app.js', old_string: 'x=1', new_string: 'x=2' }) },
      { type: 'tool.result', id: 'e1', ok: true, output: 'ok' },
      { type: 'tool.call', id: 'e2', name: 'run_command', args: JSON.stringify({ command: 'npm test' }) },
      { type: 'tool.result', id: 'e2', ok: true, output: 'pass' },
      { type: 'text.delta', text: 'Done.' },
    ],
  });

  // 2. GM trajectory without test verification
  collector.captureCompletedTurn({
    sessionId: 's-gm',
    taskId: 't-gm',
    agentRole: 'gm',
    workspace: '/home/dev/app',
    model: { provider: 'harness', harness: 'claude-code', model: 'claude-opus-4-6' },
    inputMessages: [{ role: 'user', content: 'Coordinate task' }],
    events: [
      { type: 'tool.call', id: 'g1', name: 'start_session', args: JSON.stringify({ title: 'fix' }) },
      { type: 'tool.result', id: 'g1', ok: true, output: 'spawned' },
      { type: 'text.delta', text: 'Assigned to worker.' },
    ],
  });

  await collector.flush();
  const all = storage.loadAll().map((x) => x.trajectory);
  assert.equal(all.length, 2);

  for (const fmt of EXPORT_FORMATS) {
    const out = exportJsonl(all, { format: fmt });
    assert.ok(out.lineCount >= 1, `format ${fmt} must produce at least 1 line`);
    const lines = out.jsonl.trim().split('\n');
    assert.equal(lines.length, out.lineCount);
    for (const line of lines) {
      const check = validateExportLine(line, fmt);
      assert.equal(check.ok, true, `format ${fmt} validation failed: ${check.errors.join(', ')}`);
    }
  }

  // Test filters: verifiedOnly, hasThinking, language, licenseFilter
  const onlyVerified = exportJsonl(all, { format: 'full', verifiedOnly: true, hasThinking: 'complete', language: 'javascript', licenseFilter: 'open_weights' });
  assert.equal(onlyVerified.trajectoryCount, 1);

  const gmOnly = exportJsonl(all, { format: 'gm_only' });
  assert.equal(gmOnly.trajectoryCount, 1);

  const workerOnly = exportJsonl(all, { format: 'worker_only' });
  assert.equal(workerOnly.trajectoryCount, 1);

  // Pre-export review check
  const rev = reviewExport(all, { format: 'openai_messages' });
  assert.equal(rev.matchedCount, 2);
  assert.ok(rev.samples.length >= 1);
  assert.ok(Array.isArray(rev.samples[0].loss_mask));
  assert.equal(rev.samples[0].loss_mask.length, rev.samples[0].messages.length);
  assert.equal(typeof auditTrajectory(all[0]).clean, 'boolean');
});

// ── Test 11: Collector failure never disrupts normal turn execution ─────
await test('11. Collector failure never disrupts or throws during normal turn execution', async () => {
  const dataDir = makeTempDataDir('isolated');
  const storage = new TrajectoryStorage({ dataDir });
  storage.updateConfig({ enabled: true });

  // Inject broken appendRecord that always rejects
  storage.appendRecord = async () => {
    throw new Error('simulated disk full error');
  };

  const collector = new TrajectoryCollector({ storage, dataDirs: [dataDir] });

  // Simulate normal agent turn wrapped with collector
  let turnResult = null;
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
  turnResult = 'ok';
  collector.finishCapture(cid, {});
  await collector.flush();

  assert.equal(turnResult, 'ok', 'normal turn must succeed despite collector failure');
  assert.equal(emitted.length, 2, 'normal events must be delivered untouched');
  assert.ok(storage.getStats().collectorErrorCount >= 1, 'collector error recorded internally');
});

// ── Test 12: Per-project exclusion + HTTP API route end-to-end ──────────
await test('12. Per-project exclusion and /api/trajectory/* routes work end-to-end', async () => {
  const dataDir = makeTempDataDir('api');
  const excludedWs = path.join(baseTmp, 'excluded-proj');
  const includedWs = path.join(baseTmp, 'included-proj');
  const svc = createTrajectoryService({
    dataDir,
    settings: { workspaces: () => [{ path: excludedWs, name: 'excluded-proj' }, { path: includedWs, name: 'included-proj' }] },
  });

  // Start minimal ephemeral HTTP server on port 0 serving only trajectoryRoute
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
  const base = `http://127.0.0.1:${port}`;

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
    // Default OFF
    const s0 = (await httpReq('/api/trajectory/settings')).json();
    assert.equal(s0.config.enabled, false);
    assert.equal(s0.config.pathMaskMode, 'randomized');

    // Enable + exclude one project
    const s1 = (await httpReq('/api/trajectory/settings', {
      method: 'PUT',
      body: { enabled: true, projectModes: { [excludedWs]: 'exclude', [includedWs]: 'include' } },
    })).json();
    assert.equal(s1.config.enabled, true);

    // Excluded project must NOT capture
    const cExcl = svc.collector.captureCompletedTurn({ sessionId: 'sx', workspace: excludedWs, model: { provider: 'mock', model: 'mock-agent' }, events: [{ type: 'text.delta', text: 'skip' }] });
    assert.equal(cExcl, null);

    // Included project MUST capture
    const cIncl = svc.collector.captureCompletedTurn({
      sessionId: 'si',
      workspace: includedWs,
      model: { provider: 'mock', model: 'mock-agent' },
      inputMessages: [{ role: 'user', content: 'hello' }],
      events: [{ type: 'text.delta', text: 'captured' }],
    });
    await svc.collector.flush();
    assert.ok(cIncl);

    const stats = (await httpReq('/api/trajectory/stats')).json();
    assert.equal(stats.trajectoryCount, 1);

    const list = (await httpReq('/api/trajectory/list')).json();
    assert.equal(list.total, 1);
    assert.equal(list.items[0].trajectory_id, cIncl);

    const item = (await httpReq(`/api/trajectory/items/${cIncl}`)).json();
    assert.equal(item.trajectory.trajectory_id, cIncl);

    const rev = (await httpReq('/api/trajectory/export/review', {
      method: 'POST',
      body: { format: 'openai_messages' },
    })).json();
    assert.equal(rev.matchedCount, 1);

    const expRes = await httpReq('/api/trajectory/export', {
      method: 'POST',
      body: { format: 'openai_messages' },
    });
    assert.equal(expRes.status, 200);
    assert.equal(validateExportLine(expRes.text.trim(), 'openai_messages').ok, true);

    const del = (await httpReq(`/api/trajectory/items/${cIncl}`, { method: 'DELETE' })).json();
    assert.equal(del.deleted, true);
    const listAfter = (await httpReq('/api/trajectory/list')).json();
    assert.equal(listAfter.total, 0);
  } finally {
    await new Promise((r) => srv.close(r));
  }
});

// Clean up temporary test folder
fs.rmSync(baseTmp, { recursive: true, force: true });

console.log(`\ntrajectory-test: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
