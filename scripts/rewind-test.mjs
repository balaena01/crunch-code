// Phase 2 /rewind automated tests:
//   1. Turn-boundary checkpoint capture, changed-file tracking, kind:'off' & >5MB skipping, blob GC protection
//   2. /rewind/plan external-edit detection (default skip vs explicit allowExternal)
//   3. 3 modes ('both', 'files', 'conversation') + 1-click Undo (/rewind/undo) in both git and non-git folders
//   4. 409 conflict guards (self running, another session running on same folder; conversation-only still allowed)
//   5. Claude Code harnessMark.messageUuid capture & --resume-session-at + --fork-session args (fake-claude.mjs)
//   6. Codex harnessMark.turnId capture & thread/fork RPC (fake-codex.mjs)
//   7. ACP / fallback session clear + carryConversation() handoff
//   8. /rewind slash menu filtering across normal, GM, skill, and character sessions
// Uses only fake CLIs and mock runners; never calls a real model or API.
import { TEST_DATA_DIR } from './lib/test-env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkDataDir, testPath } from './lib/test-paths.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.env.CRUNCH_CLAUDE_BIN = path.join(ROOT, 'scripts', 'fixtures', 'fake-claude.mjs');
process.env.CRUNCH_CODEX_BIN = path.join(ROOT, 'scripts', 'fixtures', 'fake-codex.mjs');

await checkDataDir();

const { SessionStore } = await import('../server/sessions.js');
const { HarnessRegistry } = await import('../server/harness/index.js');
const { slashCommands } = await import('../server/skills/command.js');
const { rewindRoute } = await import('../server/routes/rewind.js');
const { placeOf, pruneBlobs, hasBlob, OUTCOME_LIMITS } = await import('../server/outcome.js');
const {
  captureBefore,
  captureAfter,
  readCheckpoint,
  planFileRewind,
  applyFileRewind,
  undoFileRewind,
  readRewindBackup,
  writeRewindBackup,
  collectPinnedHashes,
  pinnedHashCacheStats,
} = await import('../server/checkpoints.js');
const { carryConversation } = await import('../server/carry.js');

let pass = 0;
let fail = 0;
function check(ok, msg) {
  if (ok) {
    pass++;
    console.log(`  PASS  ${msg}`);
  } else {
    fail++;
    console.error(`  FAIL  ${msg}`);
  }
}

const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-rewind-test-'));
const unitCpDir = path.join(tmpBase, 'unit-cp-sessions');
const sessionsDir = path.join(TEST_DATA_DIR, 'sessions');

function initGitRepo(dir) {
  fs.mkdirSync(dir, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir, windowsHide: true });
  execFileSync('git', ['config', 'core.autocrlf', 'false'], { cwd: dir, windowsHide: true });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir, windowsHide: true });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, windowsHide: true });
  fs.writeFileSync(path.join(dir, 'app.txt'), 'v0\n');
  fs.writeFileSync(path.join(dir, 'keep.txt'), 'keep0\n');
  execFileSync('git', ['add', 'app.txt', 'keep.txt'], { cwd: dir, windowsHide: true });
  execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: dir, windowsHide: true });
}

// Helper: wait until session turn finishes
function waitIdle(store, sid, timeoutMs = 15000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      if (!store.runs.has(sid)) return resolve();
      if (Date.now() - start > timeoutMs) return reject(new Error(`timeout waiting for ${sid}`));
      setTimeout(tick, 30);
    };
    tick();
  });
}

try {
  // ── 1. Slash menu /rewind filtering ───────────────────────────────────
  check(
    slashCommands({ provider: 'openai' }).some((c) => c.name === 'rewind') &&
      slashCommands({ provider: 'harness', harness: 'claude-code' }).some((c) => c.name === 'rewind') &&
      slashCommands({ provider: 'harness', harness: 'codex' }).some((c) => c.name === 'rewind') &&
      slashCommands({ provider: 'harness', harness: 'grok' }).some((c) => c.name === 'rewind'),
    '/rewind appears in slash menu for normal sessions on all providers/harnesses',
  );
  check(
    !slashCommands({ kind: 'gm', provider: 'harness', harness: 'claude-code' }).some((c) => c.name === 'rewind') &&
      !slashCommands({ kind: 'skill', provider: 'harness', harness: 'codex' }).some((c) => c.name === 'rewind') &&
      !slashCommands({ kind: 'character', provider: 'openai' }).some((c) => c.name === 'rewind'),
    '/rewind is hidden for GM, skill, and character sessions',
  );

  // ── 2. Checkpoint capture, >5MB skip, kind:'off', blob GC protection ──
  const gitRepo = path.join(tmpBase, 'git-repo');
  initGitRepo(gitRepo);

  // Make a dirty file before turn so its bytes are stored in outcome blobs
  fs.writeFileSync(path.join(gitRepo, 'app.txt'), 'v1-dirty\n');
  const h1 = await captureBefore(unitCpDir, 'cp-unit', 't-unit-1', gitRepo);
  fs.writeFileSync(path.join(gitRepo, 'app.txt'), 'v2-after\n');
  fs.writeFileSync(path.join(gitRepo, 'big.bin'), Buffer.alloc(OUTCOME_LIMITS.bigBytes + 64, 0x41));
  const sum1 = await captureAfter(unitCpDir, 'cp-unit', 't-unit-1', h1);
  const cp1 = readCheckpoint(unitCpDir, 'cp-unit', 't-unit-1');
  const pl = await placeOf(gitRepo);
  const dirtyHash = cp1 && cp1.before && cp1.before.files && cp1.before.files['app.txt'] && cp1.before.files['app.txt'].hash;
  check(sum1 && sum1.ok && sum1.changed >= 2 && !!dirtyHash && hasBlob(pl, dirtyHash), 'checkpoint records changed files and stores dirty blob');

  // Verify pruneBlobs protects hashes referenced by checkpoints even when time is far in the future
  const pruned = pruneBlobs(pl.blobs, Date.now() + 30 * 86400000);
  check(hasBlob(pl, dirtyHash) && pruned >= 0, 'pruneBlobs preserves blobs referenced by active checkpoints');

  // Remove big.bin so later tests stay clean
  fs.rmSync(path.join(gitRepo, 'big.bin'), { force: true });

  // kind:'off' check on DATA_DIR (refused by folderRefusal)
  const hOff = await captureBefore(unitCpDir, 'cp-off', 't-off-1', TEST_DATA_DIR);
  const sumOff = await captureAfter(unitCpDir, 'cp-off', 't-off-1', hOff);
  check(sumOff && !sumOff.ok && sumOff.reason === 'data', `DATA_DIR checkpoint auto-disables with reason='data' (${JSON.stringify(sumOff)})`);

  // ── 3. Full SessionStore rewind flow (git repo, 3 modes, external edit, Undo, conflict) ──
  fs.writeFileSync(path.join(gitRepo, 'app.txt'), 'v0\n');
  const harnesses = new HarnessRegistry();
  const fakeSettings = {
    defaultModel: 'openai/mock-loop',
    defaultPermission: 'ask',
    replyLang: 'en',
    harness: harnesses,
    workspaces: [gitRepo],
    lastWorkspace: gitRepo,
    addWorkspace: (w) => w,
    setDefaultModel: () => {},
    setDefaultPermission: () => {},
    resolve: (ref) => {
      if (ref === 'claude-code/default') return { ref, provider: 'harness', harness: 'claude-code', model: 'default', label: 'Claude', providerLabel: 'Claude Code', ready: true, vision: true };
      if (ref === 'codex/fake-codex') return { ref, provider: 'harness', harness: 'codex', model: 'fake-codex', label: 'Codex', providerLabel: 'Codex', ready: true, vision: true };
      if (ref === 'grok/default') return { ref, provider: 'harness', harness: 'grok', model: 'default', label: 'Grok', providerLabel: 'Grok Build', ready: true, vision: true };
      return { ref: 'openai/mock-loop', provider: 'openai', model: 'mock-loop', label: 'MockLoop', providerLabel: 'OpenAI', ready: true, vision: false };
    },
  };

  let runnerAction = null;
  const store = new SessionStore({
    dir: sessionsDir,
    settings: fakeSettings,
    runner: async (opts) => {
      if (runnerAction) return runnerAction(opts);
      if (opts.model.provider === 'harness') {
        return harnesses.runTurn(opts.model.harness, {
          messages: opts.messages,
          emit: opts.emit,
          signal: opts.signal,
          approve: opts.approve,
          workspace: opts.workspace,
          model: opts.model.model,
          resume: opts.harnessSession,
          resumeSessionAt: opts.resumeSessionAt,
          forkSession: opts.forkSession,
          onSession: opts.onHarnessSession,
          onCheckpoint: opts.onCheckpoint,
          carryHistory: opts.carryHistory,
        });
      }
      opts.emit({ type: 'turn.start' });
      const text = String(opts.messages[opts.messages.length - 1].content || '');
      if (text.includes('write-t1')) {
        fs.writeFileSync(path.join(opts.workspace, 'app.txt'), 'after-t1\n');
        fs.writeFileSync(path.join(opts.workspace, 'added-t1.txt'), 'new1\n');
      } else if (text.includes('write-t2')) {
        fs.writeFileSync(path.join(opts.workspace, 'app.txt'), 'after-t2\n');
        fs.writeFileSync(path.join(opts.workspace, 'keep.txt'), 'keep-t2\n');
      } else if (text.includes('write-big')) {
        fs.writeFileSync(path.join(opts.workspace, 'huge.bin'), Buffer.alloc(OUTCOME_LIMITS.bigBytes + 32, 0x42));
      }
      opts.emit({ type: 'text.delta', text: `reply:${text}` });
      opts.emit({ type: 'turn.end', messages: [{ role: 'assistant', content: `reply:${text}` }] });
    },
  });

  const s = store.create({ title: 'rewind-main', workspace: gitRepo, modelRef: 'openai/mock-loop' });

  // Turn 1: modifies app.txt & creates added-t1.txt
  const { turnId: t1 } = store.startTurn(s.id, { content: 'write-t1', display: { text: 'write-t1' } });
  await waitIdle(store, s.id);
  // Turn 2: modifies app.txt & keep.txt
  const { turnId: t2 } = store.startTurn(s.id, { content: 'write-t2', display: { text: 'write-t2' } });
  await waitIdle(store, s.id);
  // Turn 3: creates >5MB huge.bin
  const { turnId: t3 } = store.startTurn(s.id, { content: 'write-big', display: { text: 'write-big' } });
  await waitIdle(store, s.id);

  check(s.turns.length === 3 && s.turns[0].checkpoint?.ok && s.turns[0].checkpoint.changed === 2, `turns recorded with checkpoints (t1 changed=${s.turns[0].checkpoint?.changed})`);

  // Simulate an external edit by the user after Turn 3 ended (modifying keep.txt)
  fs.writeFileSync(path.join(gitRepo, 'keep.txt'), 'user-external-edit\n');

  // Plan rewind to before t2 (should see app.txt in restore, keep.txt in external, huge.bin in skipped)
  const plan2 = await store.planRewind(s.id, { turnId: t2 });
  check(
    plan2.ok &&
      plan2.can.both &&
      plan2.restore.some((f) => f.rel === 'app.txt') &&
      plan2.external.some((f) => f.rel === 'keep.txt') &&
      plan2.skipped.some((f) => f.rel === 'huge.bin' && f.reason === 'big'),
    `planRewind separates restore (app.txt), external (keep.txt), and >5MB skipped (huge.bin)`,
  );

  // Execute mode:'files' WITHOUT allowExternal → restores app.txt to after-t1, leaves keep.txt untouched, keeps all 3 turns
  const rwFiles = await store.executeRewind(s.id, { turnId: t2, mode: 'files', allowExternal: [] });
  check(
    fs.readFileSync(path.join(gitRepo, 'app.txt'), 'utf8') === 'after-t1\n' &&
      fs.readFileSync(path.join(gitRepo, 'keep.txt'), 'utf8') === 'user-external-edit\n' &&
      s.turns.length === 3 &&
      rwFiles.skippedExternal.includes('keep.txt'),
    'mode=files restores tracked changes, skips external edits by default, and preserves conversation turns',
  );

  // 1-click Undo of mode:'files' → puts app.txt back to after-t2
  await store.undoRewind(s.id, { rewindId: rwFiles.rewind.id });
  check(
    fs.readFileSync(path.join(gitRepo, 'app.txt'), 'utf8') === 'after-t2\n' &&
      fs.readFileSync(path.join(gitRepo, 'keep.txt'), 'utf8') === 'user-external-edit\n',
    'undoRewind restores files back to pre-rewind state',
  );

  // Execute mode:'both' WITH allowExternal:['keep.txt'] to before t1 → restores app.txt to v0, keep.txt to keep0, moves added-t1.txt to trash, truncates turns & messages
  const rwBoth = await store.executeRewind(s.id, { turnId: t1, mode: 'both', allowExternal: ['keep.txt'] });
  const appAfterBoth = fs.readFileSync(path.join(gitRepo, 'app.txt'), 'utf8');
  const keepAfterBoth = fs.readFileSync(path.join(gitRepo, 'keep.txt'), 'utf8');
  check(
    appAfterBoth === 'v0\n' &&
      keepAfterBoth === 'keep0\n' &&
      !fs.existsSync(path.join(gitRepo, 'added-t1.txt')) &&
      s.turns.length === 0 &&
      s.messages.length === 0,
    `mode=both with allowExternal restores files, trashes added files, and truncates turns & messages (app=${JSON.stringify(appAfterBoth)} keep=${JSON.stringify(keepAfterBoth)} added=${fs.existsSync(path.join(gitRepo, 'added-t1.txt'))} turns=${s.turns.length} msgs=${s.messages.length})`,
  );

  // Undo mode:'both' → brings back all 3 turns, messages, and files!
  const undoBoth = await store.undoRewind(s.id, { rewindId: rwBoth.rewind.id });
  check(
    undoBoth.turnsRestored === 3 &&
      s.turns.length === 3 &&
      fs.readFileSync(path.join(gitRepo, 'app.txt'), 'utf8') === 'after-t2\n' &&
      fs.existsSync(path.join(gitRepo, 'added-t1.txt')),
    'undoRewind on mode=both restores dropped turns, messages, and files',
  );

  // Execute mode:'conversation' to before t3 → drops t3 only, leaves files completely untouched
  const appBeforeConvo = fs.readFileSync(path.join(gitRepo, 'app.txt'), 'utf8');
  const rwConvo = await store.executeRewind(s.id, { turnId: t3, mode: 'conversation' });
  check(store.meta(s).rewinds.at(-1).undoable === true, 'conversation rewind starts undoable');
  check(
    s.turns.length === 2 &&
      fs.readFileSync(path.join(gitRepo, 'app.txt'), 'utf8') === appBeforeConvo &&
      rwConvo.rewind.turnsDropped === 1 &&
      rwConvo.rewind.filesRestored === 0,
    'mode=conversation truncates conversation without touching files',
  );
  fs.rmSync(path.join(gitRepo, 'huge.bin'), { force: true });

  // ── 4. Conflict guards (self running & other session running in same folder) ──
  const sOther = store.create({ title: 'peer-worker', workspace: gitRepo, modelRef: 'openai/mock-loop' });
  let releasePeer = null;
  runnerAction = (opts) =>
    new Promise((resolve) => {
      opts.emit({ type: 'turn.start' });
      releasePeer = () => {
        opts.emit({ type: 'turn.end', messages: [{ role: 'assistant', content: 'peer done' }] });
        resolve();
      };
    });
  store.startTurn(sOther.id, { content: 'hold', display: { text: 'hold' } });
  // Wait briefly for peer to enter running map
  await new Promise((r) => setTimeout(r, 40));

  // Other session running in same repo → mode:'both' and 'files' must fail with 409, while mode:'conversation' succeeds!
  let otherErr = null;
  try {
    await store.executeRewind(s.id, { turnId: t2, mode: 'both' });
  } catch (err) {
    otherErr = err;
  }
  check(
    otherErr && otherErr.status === 409 && otherErr.code === 'otherRunning' && otherErr.conflict.sessions[0].id === sOther.id,
    `same-folder concurrent session blocks file rewind with 409 (${otherErr && otherErr.message})`,
  );

  // Self running → even mode:'conversation' fails with 409!
  let selfErr = null;
  try {
    await store.executeRewind(sOther.id, { turnId: 'any', mode: 'conversation' });
  } catch (err) {
    selfErr = err;
  }
  check(selfErr && selfErr.status === 409 && selfErr.code === 'selfRunning', 'self-running session blocks any rewind with 409');

  // Verify HTTP route returns 409 JSON cleanly
  let routeCode = 0;
  let routeBody = null;
  await rewindRoute(
    {},
    {},
    new URL(`http://localhost/api/sessions/${s.id}/rewind`),
    `/api/sessions/${s.id}/rewind`,
    'POST',
    {
      store,
      readJson: async () => ({ turnId: t2, mode: 'files' }),
      sendJson: (_res, code, data) => {
        routeCode = code;
        routeBody = data;
      },
    },
  );
  check(routeCode === 409 && routeBody && routeBody.code === 'otherRunning', 'POST /api/sessions/:id/rewind returns HTTP 409 on workspace conflict');

  // Conversation-only rewind still works while peer session runs
  const rwConvoBusy = await store.executeRewind(s.id, { turnId: t2, mode: 'conversation' });
  check(store.meta(s).rewinds.at(-2).undoable === false, 'another conversation rewind disables the previous Undo');
  check(rwConvoBusy.ok && s.turns.length === 1, 'mode=conversation still succeeds while another session runs in same folder');

  releasePeer();
  await waitIdle(store, sOther.id);
  runnerAction = null;

  // ── 5. Non-git folder rewind + Undo ───────────────────────────────────
  const plainDir = path.join(tmpBase, 'plain-dir');
  fs.mkdirSync(plainDir, { recursive: true });
  fs.writeFileSync(path.join(plainDir, 'notes.txt'), 'plain-v0\n');
  const sPlain = store.create({ title: 'plain-session', workspace: plainDir, modelRef: 'openai/mock-loop' });
  const { turnId: pt1 } = store.startTurn(sPlain.id, { content: 'write-t1', display: { text: 'write-t1' } });
  await waitIdle(store, sPlain.id);
  const rwPlain = await store.executeRewind(sPlain.id, { turnId: pt1, mode: 'both' });
  check(
    !fs.existsSync(path.join(plainDir, 'app.txt')) && !fs.existsSync(path.join(plainDir, 'added-t1.txt')) && fs.readFileSync(path.join(plainDir, 'notes.txt'), 'utf8') === 'plain-v0\n',
    'non-git folder rewind restores folder via outcome.js bare-git tree snapshots',
  );
  await store.undoRewind(sPlain.id, { rewindId: rwPlain.rewind.id });
  check(fs.readFileSync(path.join(plainDir, 'app.txt'), 'utf8') === 'after-t1\n', 'non-git folder undoRewind restores files');

  // ── 6. Claude Code: messageUuid capture & --resume-session-at --fork-session ──
  const sClaude = store.create({ title: 'claude-rw', workspace: gitRepo, modelRef: 'claude-code/default' });
  store.startTurn(sClaude.id, { content: '[rewind-echo] first', display: { text: 'first' } });
  await waitIdle(store, sClaude.id);
  const firstCcUuid = sClaude.turns[0].harnessMark && sClaude.turns[0].harnessMark.messageUuid;
  const origCcSid = sClaude.harnessSessions && sClaude.harnessSessions['claude-code'];
  check(!!firstCcUuid && !!origCcSid, `Claude Code captures harnessMark.messageUuid (${firstCcUuid}) and session id (${origCcSid})`);

  const { turnId: ccT2 } = store.startTurn(sClaude.id, { content: '[rewind-echo] second', display: { text: 'second' } });
  await waitIdle(store, sClaude.id);

  // Rewind before Turn 2 → sets s.rewindPending['claude-code'] with Turn 1's messageUuid
  const rwCc = await store.executeRewind(sClaude.id, { turnId: ccT2, mode: 'conversation' });
  check(
    rwCc.harnessActions['claude-code'] === 'forkPending' &&
      sClaude.rewindPending['claude-code'] &&
      sClaude.rewindPending['claude-code'].messageUuid === firstCcUuid &&
      sClaude.rewindPending['claude-code'].fork === true,
    'Claude Code rewind queues --resume-session-at <prevTurnUuid> --fork-session for next turn',
  );

  // Next turn invokes fake-claude with --resume-session-at & --fork-session and updates harnessSessions to forked id
  store.startTurn(sClaude.id, { content: '[rewind-echo] third', display: { text: 'third' } });
  await waitIdle(store, sClaude.id);
  const t3Full = store.turnOf(sClaude, sClaude.turns[sClaude.turns.length - 1]);
  const t3Text = (t3Full.events || []).filter((e) => e.type === 'text.delta').map((e) => e.text).join('');
  const forkedCcSid = sClaude.harnessSessions['claude-code'];
  check(
    t3Text.includes(`resumeAt=${firstCcUuid}`) &&
      t3Text.includes('forked=yes') &&
      forkedCcSid &&
      forkedCcSid !== origCcSid &&
      !sClaude.rewindPending['claude-code'],
    `Claude Code next turn passes --resume-session-at + --fork-session and switches to forked id (${forkedCcSid})`,
  );

  // ── 7. Codex: turnId capture & thread/fork RPC ────────────────────────
  const sCodex = store.create({ title: 'codex-rw', workspace: gitRepo, modelRef: 'codex/fake-codex', permission: 'full' });
  store.startTurn(sCodex.id, { content: 'codex turn 1', display: { text: 'codex turn 1' } });
  await waitIdle(store, sCodex.id);
  const origCxTid = sCodex.harnessSessions && sCodex.harnessSessions.codex;
  const { turnId: cxT2 } = store.startTurn(sCodex.id, { content: 'codex turn 2', display: { text: 'codex turn 2' } });
  await waitIdle(store, sCodex.id);
  const cxT2TurnId = sCodex.turns[1].harnessMark && sCodex.turns[1].harnessMark.turnId;
  check(!!origCxTid && !!cxT2TurnId, `Codex captures harnessMark.turnId (${cxT2TurnId}) on thread (${origCxTid})`);

  const rwCx = await store.executeRewind(sCodex.id, { turnId: cxT2, mode: 'conversation' });
  const forkedCxTid = sCodex.harnessSessions && sCodex.harnessSessions.codex;
  check(
    rwCx.harnessActions.codex === 'forked' &&
      forkedCxTid &&
      forkedCxTid !== origCxTid &&
      forkedCxTid.startsWith(`fork_${origCxTid}_`),
    `Codex rewind calls thread/fork(beforeTurnId) and switches to forked thread (${forkedCxTid})`,
  );

  // ── 8. ACP / fallback: clears harnessSessions & carries kept LOG only ─
  const sAcp = store.create({ title: 'acp-rw', workspace: gitRepo, modelRef: 'openai/mock-loop' });
  store.startTurn(sAcp.id, { content: 'kept turn text', display: { text: 'kept turn text' } });
  await waitIdle(store, sAcp.id);
  const { turnId: acpT2 } = store.startTurn(sAcp.id, { content: 'dropped turn text', display: { text: 'dropped turn text' } });
  await waitIdle(store, sAcp.id);
  sAcp.harnessSessions = { grok: 'grok-sess-123' };

  const rwAcp = await store.executeRewind(sAcp.id, { turnId: acpT2, mode: 'conversation' });
  const carried = carryConversation(sAcp.turns, {
    harness: 'grok',
    resuming: false,
    full: (t) => store.turnOf(sAcp, t),
    modelName: () => 'Grok',
  });
  check(
    rwAcp.harnessActions.grok === 'carry' &&
      !sAcp.harnessSessions.grok &&
      carried &&
      carried.text.includes('kept turn text') &&
      !carried.text.includes('dropped turn text'),
    'ACP rewind clears harnessSessions and carryConversation() carries only kept turns',
  );

  // ── 9. Regression: undoSessionRewind rejects 409 if new turns were added after rewind ──
  const regRepo1 = path.join(tmpBase, 'reg-undo-turns');
  initGitRepo(regRepo1);
  const sReg1 = store.create({ title: 'reg-turns', workspace: regRepo1, modelRef: 'openai/mock-loop' });
  store.startTurn(sReg1.id, { content: 'write-t1', display: { text: 'write-t1' } });
  await waitIdle(store, sReg1.id);
  const { turnId: regT2 } = store.startTurn(sReg1.id, { content: 'write-t2', display: { text: 'write-t2' } });
  await waitIdle(store, sReg1.id);

  const rwReg1 = await store.executeRewind(sReg1.id, { turnId: regT2, mode: 'both' });
  const fresh = store.meta(sReg1).rewinds.at(-1);
  check(fresh.undoable === true && fresh.turnCount === 1 && !('undoable' in sReg1.rewinds.at(-1)),
    'both rewind starts undoable without mutating the stored entry');
  // Start a new turn after rewind -> conversation has diverged
  store.startTurn(sReg1.id, { content: 'new-after-rewind', display: { text: 'new-after-rewind' } });
  await waitIdle(store, sReg1.id);
  const msgsBeforeUndoFail = sReg1.messages.length;
  const stale = store.meta(sReg1).rewinds.at(-1);
  check(stale.undoable === false && store.rewindTurns(sReg1.id).rewinds.at(-1).undoable === false,
    'meta and rewind list disable Undo after a new turn');
  const undoPath = `/api/sessions/${sReg1.id}/rewind/undo`;
  await rewindRoute({}, {}, new URL(undoPath, 'http://localhost'), undoPath, 'POST', {
    store,
    readJson: async () => ({ rewindId: fresh.id }),
    sendJson: (_res, code, data) => check(code === 409 && data.code === 'turnsChanged', 'POST rewind/undo rejects a stale rewind'),
  });
  const turnsBeforeUndoFail = sReg1.turns.map((t) => t.id);
  const appBeforeUndoFail = fs.readFileSync(path.join(regRepo1, 'app.txt'), 'utf8');

  let divergedErr = null;
  try {
    await store.undoRewind(sReg1.id, { rewindId: rwReg1.rewind.id });
  } catch (err) {
    divergedErr = err;
  }
  check(
    divergedErr &&
      divergedErr.status === 409 &&
      divergedErr.code === 'turnsChanged' &&
      sReg1.messages.length === msgsBeforeUndoFail &&
      JSON.stringify(sReg1.turns.map((t) => t.id)) === JSON.stringify(turnsBeforeUndoFail) &&
      fs.readFileSync(path.join(regRepo1, 'app.txt'), 'utf8') === appBeforeUndoFail,
    `undoRewind rejects with 409 (turnsChanged) when new turns were added after rewind, leaving files & convo intact`,
  );

  // Legacy backup without postRewindTurnIds: still rejects when a new turn was added, succeeds when unchanged
  const legacyBackup = readRewindBackup(sessionsDir, sReg1.id, rwReg1.rewind.id);
  delete legacyBackup.postRewindTurnIds;
  delete sReg1.rewinds.at(-1).turnCount;
  check(store.meta(sReg1).rewinds.at(-1).undoable === false, 'legacy entry without turnCount detects a new turn');
  writeRewindBackup(sessionsDir, sReg1.id, legacyBackup);
  let legacyDivergedErr = null;
  try {
    await store.undoRewind(sReg1.id, { rewindId: rwReg1.rewind.id });
  } catch (err) {
    legacyDivergedErr = err;
  }
  check(
    legacyDivergedErr && legacyDivergedErr.status === 409 && legacyDivergedErr.code === 'turnsChanged',
    'legacy backup without postRewindTurnIds still rejects Undo with 409 when newer turns exist',
  );

  // Legacy backup without postRewindTurnIds succeeds when no turns were added
  const sRegLegacyOk = store.create({ title: 'reg-legacy-ok', workspace: regRepo1, modelRef: 'openai/mock-loop' });
  const { turnId: legT1 } = store.startTurn(sRegLegacyOk.id, { content: 'hello-legacy', display: { text: 'hello-legacy' } });
  await waitIdle(store, sRegLegacyOk.id);
  const rwLeg = await store.executeRewind(sRegLegacyOk.id, { turnId: legT1, mode: 'conversation' });
  const legBak = readRewindBackup(sessionsDir, sRegLegacyOk.id, rwLeg.rewind.id);
  delete legBak.postRewindTurnIds;
  writeRewindBackup(sessionsDir, sRegLegacyOk.id, legBak);
  const undoLeg = await store.undoRewind(sRegLegacyOk.id, { rewindId: rwLeg.rewind.id });
  check(undoLeg.ok && sRegLegacyOk.turns.length === 1, 'legacy backup without postRewindTurnIds still allows Undo when turns are unchanged');

  // ── 10. Regression: undoFileRewind protects post-rewind manual external edits ──
  const regRepo2 = path.join(tmpBase, 'reg-undo-external');
  initGitRepo(regRepo2);
  const sReg2 = store.create({ title: 'reg-ext-undo', workspace: regRepo2, modelRef: 'openai/mock-loop' });
  store.startTurn(sReg2.id, { content: 'write-t1', display: { text: 'write-t1' } });
  await waitIdle(store, sReg2.id);
  const { turnId: extT2 } = store.startTurn(sReg2.id, { content: 'write-t2', display: { text: 'write-t2' } });
  await waitIdle(store, sReg2.id);

  // Rewind files to before extT2: app.txt -> after-t1, keep.txt -> keep0
  const rwExt = await store.executeRewind(sReg2.id, { turnId: extT2, mode: 'files' });
  store.startTurn(sReg2.id, { content: 'no edits', display: { text: 'no edits' } });
  await waitIdle(store, sReg2.id);
  check(store.meta(sReg2).rewinds.at(-1).undoable === true, 'files rewind stays undoable after a new turn');
  // User manually edits keep.txt and creates a new file user-note.txt AFTER the rewind
  fs.writeFileSync(path.join(regRepo2, 'keep.txt'), 'manual-after-rewind\n');
  fs.writeFileSync(path.join(regRepo2, 'user-note.txt'), 'mine\n');

  const undoExt = await store.undoRewind(sReg2.id, { rewindId: rwExt.rewind.id });
  const undone = store.meta(sReg2).rewinds.at(-1);
  check(undoExt.ok && undone.undone && undone.undoable === false, 'undone files rewind cannot be undone again');
  check(
    undoExt.ok &&
      fs.readFileSync(path.join(regRepo2, 'app.txt'), 'utf8') === 'after-t2\n' &&
      fs.readFileSync(path.join(regRepo2, 'keep.txt'), 'utf8') === 'manual-after-rewind\n' &&
      fs.readFileSync(path.join(regRepo2, 'user-note.txt'), 'utf8') === 'mine\n' &&
      undoExt.skippedExternal.includes('keep.txt') &&
      undoExt.skippedExternal.includes('user-note.txt'),
    `undoRewind restores untouched files (app.txt) and skips post-rewind manual edits (${JSON.stringify(undoExt.skippedExternal)})`,
  );

  // Explicit allowExternal: true on undoFileRewind forces restore when requested
  const rwExtBak = readRewindBackup(sessionsDir, sReg2.id, rwExt.rewind.id);
  const forcedUndo = await undoFileRewind({
    sessionsDir,
    sessionId: sReg2.id,
    rewindId: `${rwExt.rewind.id}-force`,
    workspace: regRepo2,
    preRewindSnap: rwExtBak.preRewindSnap,
    postRewindSnap: rwExtBak.postRewindSnap,
    allowExternal: true,
  });
  check(
    forcedUndo.ok &&
      forcedUndo.skippedExternal.length === 0 &&
      fs.readFileSync(path.join(regRepo2, 'keep.txt'), 'utf8') === 'keep-t2\n' &&
      !fs.existsSync(path.join(regRepo2, 'user-note.txt')),
    'undoFileRewind with allowExternal: true overwrites post-rewind manual edits when explicitly allowed',
  );

  // ── 11. Regression: planFileRewind conservatively classifies diffs as external when `after` is missing ──
  const regRepo3 = path.join(tmpBase, 'reg-missing-after');
  initGitRepo(regRepo3);
  const cpMissingDir = path.join(tmpBase, 'reg-missing-cp');
  await captureBefore(cpMissingDir, 'sess-miss', 'turn-crash', regRepo3);
  // Turn crashed before captureAfter ran, and user also edited app.txt
  fs.writeFileSync(path.join(regRepo3, 'app.txt'), 'edited-without-after\n');

  const missPlan = await planFileRewind({
    sessionsDir: cpMissingDir,
    sessionId: 'sess-miss',
    workspace: regRepo3,
    targetTurnId: 'turn-crash',
    latestTurnIds: ['turn-crash'],
  });
  check(
    missPlan.ok &&
      missPlan.missingAfter === true &&
      missPlan.restore.length === 0 &&
      missPlan.external.some((f) => f.rel === 'app.txt'),
    'planFileRewind classifies all diffs conservatively as external when after snapshot is missing',
  );

  const missApplySkip = await applyFileRewind({
    sessionsDir: cpMissingDir,
    sessionId: 'sess-miss',
    rewindId: 'rw-miss-skip',
    plan: missPlan,
    allowExternal: [],
  });
  check(
    missApplySkip.skippedExternal.includes('app.txt') && fs.readFileSync(path.join(regRepo3, 'app.txt'), 'utf8') === 'edited-without-after\n',
    'applyFileRewind does not silently overwrite files when after snapshot is missing and allowExternal is empty',
  );

  const missApplyAllow = await applyFileRewind({
    sessionsDir: cpMissingDir,
    sessionId: 'sess-miss',
    rewindId: 'rw-miss-allow',
    plan: missPlan,
    allowExternal: ['app.txt'],
  });
  check(
    missApplyAllow.ok && fs.readFileSync(path.join(regRepo3, 'app.txt'), 'utf8') === 'v0\n',
    'applyFileRewind still restores missing-after files when explicitly listed in allowExternal',
  );

  // ── 12. Regression: collectPinnedHashes caches unchanged files and invalidates on add/update/delete ──
  const cacheDir = path.join(tmpBase, 'reg-pinned-cache');
  const cpFolder = path.join(cacheDir, 'sessA', 'checkpoints');
  const rwFolder = path.join(cacheDir, 'sessA', 'rewinds');
  fs.mkdirSync(cpFolder, { recursive: true });
  fs.mkdirSync(rwFolder, { recursive: true });
  const f1 = path.join(cpFolder, 't1.json');
  const f2 = path.join(rwFolder, 'r1.json');
  fs.writeFileSync(f1, JSON.stringify({ before: { files: { 'a.txt': { hash: 'hash_a1' } } }, after: { files: { 'a.txt': { hash: 'hash_a2' } } } }));
  fs.writeFileSync(f2, JSON.stringify({ preRewindSnap: { files: { 'b.txt': { hash: 'hash_b1' } } } }));

  const st0 = pinnedHashCacheStats();
  const set1 = collectPinnedHashes(cacheDir);
  const st1 = pinnedHashCacheStats();
  const set2 = collectPinnedHashes(cacheDir);
  const st2 = pinnedHashCacheStats();
  check(
    set1.has('hash_a1') &&
      set1.has('hash_a2') &&
      set1.has('hash_b1') &&
      st1.misses - st0.misses === 2 &&
      st2.misses === st1.misses &&
      st2.hits - st1.hits === 2 &&
      set2.size === set1.size,
    'collectPinnedHashes caches unchanged files (0 extra reads on second scan, 2 cache hits)',
  );

  // Add a new file: only the new file misses cache
  const f3 = path.join(cpFolder, 't2.json');
  fs.writeFileSync(f3, JSON.stringify({ before: { files: { 'c.txt': { hash: 'hash_c1' } } } }));
  const set3 = collectPinnedHashes(cacheDir);
  const st3 = pinnedHashCacheStats();
  check(
    set3.has('hash_c1') && st3.misses - st2.misses === 1 && st3.hits - st2.hits === 2,
    'collectPinnedHashes picks up newly added checkpoint while keeping cached hits for unchanged files',
  );

  // Update existing file (different size/content): only updated file misses cache
  fs.writeFileSync(f1, JSON.stringify({ before: { files: { 'a.txt': { hash: 'hash_a1_updated_longer' } } } }));
  const set4 = collectPinnedHashes(cacheDir);
  const st4 = pinnedHashCacheStats();
  check(
    set4.has('hash_a1_updated_longer') && !set4.has('hash_a1') && st4.misses - st3.misses === 1 && st4.hits - st3.hits === 2,
    'collectPinnedHashes invalidates and re-reads modified checkpoint JSON',
  );

  // Delete a file: its hashes are immediately dropped from cache and result
  fs.rmSync(f2, { force: true });
  const set5 = collectPinnedHashes(cacheDir);
  const st5 = pinnedHashCacheStats();
  check(
    !set5.has('hash_b1') && set5.has('hash_c1') && st5.misses === st4.misses && st5.hits - st4.hits === 2,
    'collectPinnedHashes drops deleted rewind JSON hashes immediately',
  );
  const { rewindBanner, syncRewindBanners } = await import('../web/js/rewind.js');
  globalThis.document = {
    createElement: () => ({
      dataset: {}, children: [],
      append(...nodes) {
        for (const node of nodes) {
          this.children.push(node);
          node.remove = () => this.children.splice(this.children.indexOf(node), 1);
        }
      },
      querySelector(sel) { return this.children.find(node => node.className.split(' ').includes(sel.slice(1))); },
    }),
  };
  try {
    const banner = rewindBanner(fresh);
    const button = '.rw-undo-btn';
    check(banner.querySelector(button) && !rewindBanner(stale).querySelector(button) && !rewindBanner(undone).querySelector(button),
      'only an undoable banner renders Undo');
    syncRewindBanners({ querySelectorAll: () => [banner] }, [stale]);
    check(!banner.querySelector(button), 'live metadata removes Undo from the existing banner');
  } finally {
    delete globalThis.document;
  }
} finally {
  fs.rmSync(tmpBase, { recursive: true, force: true });
  fs.rmSync(testPath(TEST_DATA_DIR), { recursive: true, force: true });
}

console.log(`\nrewind-test: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
