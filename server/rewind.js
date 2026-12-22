// Session rewind orchestration (Phase 2: /rewind):
//   - conflict checks (self running, or another session running on the same repository / folder)
//   - dry-run plan (files to restore, external edits skipped by default, skipped big/missing files)
//   - execute rewind in 3 modes: 'both' | 'files' | 'conversation'
//     * files: always restored via server/checkpoints.js (outcome.js foundation) + pre-rewind snapshot backup
//     * conversation:
//       - own loop / mock: truncate s.messages to targetTurn.msgMark (fallback to carryConversation when CRUNCH ran)
//       - Claude Code: store s.rewindPending['claude-code'] = { sessionId, messageUuid, fork: true } (or clear if none)
//       - Codex: call harnesses.forkThread('codex', { workspace, threadId, beforeTurnId }) (fallback: clear session)
//       - ACP / fallback: clear s.harnessSessions[h] so next turn uses server/carry.js carryConversation()
//   - 1-click Undo of a rewind (restores pre-rewind files, turns, messages, and harnessSessions)
import crypto from 'node:crypto';
import { placeOf } from './outcome.js';
import { folderKey } from './swarm/savepoint.js';
import { planFileRewind, publicPlan, applyFileRewind, undoFileRewind, writeRewindBackup, readRewindBackup, readCheckpoint } from './checkpoints.js';
import { rowOfTurn } from './session-disk.js';
import { carryConversation } from './carry.js';

const MODES = new Set(['both', 'files', 'conversation']);
const MAX_REWIND_LOG = 15;

const short = (s, n = 120) => {
  const clean = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return clean.length > n ? `${clean.slice(0, n - 1)}…` : clean;
};

function makeHttpError(status, message, extra = null) {
  return Object.assign(new Error(message), { status, ...(extra || {}) });
}

function disallowSpecial(s) {
  if (s.kind === 'gm' || s.kind === 'skill' || s.kind === 'character' || s.kind === 'review') {
    throw makeHttpError(400, 'Rewind is not available for this session kind');
  }
}

async function workspaceKeyOf(workspace) {
  if (!workspace) return '';
  try {
    const pl = await placeOf(workspace);
    if (pl && pl.key) return pl.key;
  } catch {
    /* fall back to folderKey */
  }
  return folderKey(workspace);
}

// Check whether this session or another session working in the same repository/folder is currently running.
export async function rewindConflictOf(store, sessionId, { needsFiles = true } = {}) {
  const s = store.get(sessionId);
  if (store.runs.has(sessionId)) {
    return { code: 'selfRunning', sessions: [{ id: s.id, seq: s.seq, title: s.title }] };
  }
  if (!needsFiles || !s.workspace) return null;
  const myKey = await workspaceKeyOf(s.workspace);
  if (!myKey) return null;
  const busy = [];
  for (const [otherId] of store.runs) {
    if (otherId === sessionId) continue;
    const other = store.sessions.get(otherId);
    if (!other || !other.workspace) continue;
    const otherKey = await workspaceKeyOf(other.workspace);
    if (otherKey && otherKey === myKey) busy.push({ id: other.id, seq: other.seq, title: other.title });
  }
  return busy.length ? { code: 'otherRunning', sessions: busy } : null;
}

function isRewindEntryUndoable(s, entry) {
  if (entry.undone) return false;
  if (entry.mode === 'files') return true;
  if ('afterTurnId' in entry && (s.turns.at(-1)?.id ?? null) !== entry.afterTurnId) return false;
  if (entry.turnCount != null) {
    if (s.turns.length !== entry.turnCount) return false;
  } else if (s.turns.some(t => t.startedAt > entry.at)) return false;

  // The log is in insertion order, even for two rewinds in the same millisecond.
  const log = Array.isArray(s.rewinds) ? s.rewinds : [];
  const index = log.findIndex(r => r.id === entry.id);
  return !log.some((r, i) => !r.undone && (r.mode === 'both' || r.mode === 'conversation') &&
    (index < 0 ? r.at > entry.at : i > index));
}

export function rewindViews(s) {
  if (!Array.isArray(s.rewinds)) return [];
  return s.rewinds.slice(-MAX_REWIND_LOG).map(entry => ({
    ...entry, undoable: isRewindEntryUndoable(s, entry),
  }));
}

// List turns available as rewind targets (oldest first, with checkpoint metadata) + recent rewind records.
export function listSessionRewinds(store, sessionId) {
  const s = store.get(sessionId);
  disallowSpecial(s);
  const turns = s.turns.map((rec, index) => {
    const cp = rec.checkpoint || null;
    let hasCheckpoint = !!(cp && cp.ok);
    let offReason = cp && !cp.ok ? cp.reason || 'off' : null;
    if (!cp) {
      const diskCp = readCheckpoint(store.dir, s.id, rec.id);
      if (diskCp) {
        hasCheckpoint = !diskCp.offReason && !!diskCp.before;
        offReason = diskCp.offReason || null;
      }
    }
    return {
      id: rec.id,
      index,
      startedAt: rec.startedAt || 0,
      endedAt: rec.endedAt || 0,
      text: short((rec.display && rec.display.text) || '', 160),
      outcome: rec.outcome || 'ok',
      changed: cp && typeof cp.changed === 'number' ? cp.changed : 0,
      files: cp && Array.isArray(cp.files) ? cp.files.slice(0, 10) : [],
      hasCheckpoint,
      offReason,
    };
  });
  return {
    turns,
    rewinds: rewindViews(s),
  };
}

// Dry-run plan for rewinding to the state right before `turnId`.
export async function planSessionRewind(store, sessionId, { turnId } = {}) {
  const s = store.get(sessionId);
  disallowSpecial(s);
  const idx = s.turns.findIndex((t) => t.id === String(turnId || ''));
  if (idx < 0) throw makeHttpError(404, 'Turn not found');
  const target = s.turns[idx];
  const latestTurnIds = s.turns.slice(idx).map((t) => t.id);
  const filePlan = await planFileRewind({
    sessionsDir: store.dir,
    sessionId: s.id,
    workspace: s.workspace,
    targetTurnId: target.id,
    latestTurnIds,
  });
  const selfConflict = await rewindConflictOf(store, s.id, { needsFiles: false });
  const fileConflict = selfConflict || (await rewindConflictOf(store, s.id, { needsFiles: true }));
  const canFiles = filePlan.ok && !fileConflict;
  const canConversation = !selfConflict;
  return {
    turn: {
      id: target.id,
      index: idx,
      startedAt: target.startedAt || 0,
      text: short((target.display && target.display.text) || '', 200),
      turnsDropped: s.turns.length - idx,
    },
    can: {
      both: canFiles && canConversation,
      files: canFiles,
      conversation: canConversation,
    },
    filesOffReason: filePlan.ok ? null : filePlan.reason || 'noCheckpoint',
    conflict: fileConflict,
    ...publicPlan(filePlan),
    _filePlan: filePlan,
    _idx: idx,
  };
}

function modelLabelFor(store, prev) {
  const provider = prev && prev.ref && ((store.settings && store.settings.resolve && store.settings.resolve(prev.ref)?.providerLabel) || prev.ref.split('/')[0]);
  return [provider, prev && prev.label].filter(Boolean).join(' / ') || 'AI';
}

// Execute rewind ('both' | 'files' | 'conversation') with conflict guards, pre-rewind backup, and harness fork.
export async function executeSessionRewind(store, sessionId, { turnId, mode = 'both', allowExternal = [] } = {}) {
  const s = store.get(sessionId);
  disallowSpecial(s);
  if (!MODES.has(mode)) throw makeHttpError(400, `Invalid rewind mode: ${mode}`);
  const needsFiles = mode === 'both' || mode === 'files';
  const needsConvo = mode === 'both' || mode === 'conversation';

  const conflict = await rewindConflictOf(store, s.id, { needsFiles });
  if (conflict) {
    const names = conflict.sessions.map((x) => `#${x.seq} ${x.title}`).join(', ');
    const msgText = conflict.code === 'selfRunning'
      ? 'This session is currently running. Stop the turn before rewinding.'
      : `Another session is running in the same folder (${names}). Stop it or choose conversation-only rewind.`;
    throw makeHttpError(409, msgText, { code: conflict.code, conflict });
  }

  // Wait for any asynchronous end-of-turn disk writes before mutating session state
  if (store.disk && typeof store.disk.idle === 'function') await store.disk.idle(s.id);

  const plan = await planSessionRewind(store, s.id, { turnId });
  if (needsFiles && !plan._filePlan.ok) {
    throw makeHttpError(409, `File checkpoint unavailable (${plan.filesOffReason || 'off'})`, { code: 'noCheckpoint', reason: plan.filesOffReason });
  }

  const idx = plan._idx;
  const target = s.turns[idx];
  const rewindId = `rw-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
  const now = Date.now();

  // Capture full dropped turns (with events) before truncating
  const droppedRows = needsConvo ? s.turns.slice(idx) : [];
  const droppedTurns = droppedRows.map((row) => store.turnOf(s, row));
  const prevMessages = Array.isArray(s.messages) ? s.messages.slice() : [];
  const prevHarnessSessions = { ...(s.harnessSessions || {}) };
  const prevRewindPending = s.rewindPending ? JSON.parse(JSON.stringify(s.rewindPending)) : {};
  const prevLastOutcome = s.lastOutcome || null;
  const prevLastSummary = s.lastSummary || '';
  const prevSummaryKey = s.summaryKey || null;

  // 1. Apply file rewind first (takes preRewindSnap before touching disk)
  let fileRes = { ok: true, preRewindSnap: null, postRewindSnap: null, restored: [], failed: [], skippedExternal: [] };
  if (needsFiles) {
    fileRes = await applyFileRewind({
      sessionsDir: store.dir,
      sessionId: s.id,
      rewindId,
      plan: plan._filePlan,
      allowExternal,
    });
  }

  // 2. Apply conversation rewind
  const harnessActions = {};
  if (needsConvo) {
    const keptRows = s.turns.slice(0, idx);
    s.turns = keptRows;

    // 2a. Own loop / mock messages
    const crunchUnchanged = (target.crunchSeq || 0) === (s.crunchSeq || 0);
    if (typeof target.msgMark === 'number' && target.msgMark >= 0 && target.msgMark <= s.messages.length && crunchUnchanged) {
      s.messages = s.messages.slice(0, target.msgMark);
    } else {
      // A CRUNCH happened after targetTurn (or legacy turn without msgMark): rebuild context via carryConversation
      const carried = carryConversation(keptRows, {
        harness: 'openai',
        resuming: false,
        full: (t) => store.turnOf(s, t),
        modelName: (prev) => modelLabelFor(store, prev),
      });
      s.messages = carried ? [{ role: 'user', _kind: 'rewind-carry', content: carried.text }] : [];
    }

    // 2b. External harness sessions
    const nextHarness = { ...(s.harnessSessions || {}) };
    const nextPending = { ...(s.rewindPending || {}) };
    const harnesses = store.settings && store.settings.harness;

    for (const hId of Object.keys(nextHarness)) {
      if (hId === 'codex') {
        // Prefer beforeTurnId from targetTurn or the first dropped Codex turn
        const droppedCodex = droppedRows.find((r) => r.harnessMark && r.harnessMark.harness === 'codex' && r.harnessMark.turnId);
        const beforeTurnId = droppedCodex ? droppedCodex.harnessMark.turnId : null;
        let forkedId = null;
        if (beforeTurnId && harnesses && typeof harnesses.forkThread === 'function') {
          const forked = await harnesses.forkThread('codex', { workspace: s.workspace, threadId: nextHarness.codex, beforeTurnId }).catch(() => null);
          if (forked && forked.threadId) forkedId = forked.threadId;
        }
        if (forkedId) {
          nextHarness.codex = forkedId;
          delete nextPending.codex;
          harnessActions.codex = 'forked';
        } else {
          delete nextHarness.codex;
          delete nextPending.codex;
          harnessActions.codex = 'carry';
        }
      } else if (hId === 'claude-code') {
        // Find the last kept Claude Code turn's messageUuid
        let prevMark = null;
        for (let k = keptRows.length - 1; k >= 0; k--) {
          const hm = keptRows[k].harnessMark;
          if (hm && hm.harness === 'claude-code' && hm.messageUuid) {
            prevMark = hm;
            break;
          }
        }
        if (prevMark) {
          nextPending['claude-code'] = {
            sessionId: prevMark.sessionId || nextHarness['claude-code'],
            messageUuid: prevMark.messageUuid,
            fork: true,
          };
          harnessActions['claude-code'] = 'forkPending';
        } else {
          delete nextHarness['claude-code'];
          delete nextPending['claude-code'];
          harnessActions['claude-code'] = keptRows.length ? 'carry' : 'reset';
        }
      } else {
        // ACP (Antigravity, Grok, Gemini, etc.): clear session so next turn carries kept LOG via carryConversation()
        delete nextHarness[hId];
        delete nextPending[hId];
        harnessActions[hId] = 'carry';
      }
    }
    s.harnessSessions = nextHarness;
    s.rewindPending = nextPending;

    const lastKept = keptRows[keptRows.length - 1] || null;
    s.lastOutcome = lastKept ? lastKept.outcome : null;
    s.lastSummary = lastKept ? short((lastKept.display && lastKept.display.text) || '', 80) : '';
    s.summaryKey = null;
  }

  // 3. Persist backup for 1-click Undo and record lightweight entry on session head
  const backup = {
    id: rewindId,
    at: now,
    targetTurnId: target.id,
    targetText: short((target.display && target.display.text) || '', 120),
    mode,
    undone: false,
    undoneAt: null,
    droppedTurns,
    postRewindTurnIds: s.turns.map((t) => t.id),
    prevMessages,
    prevHarnessSessions,
    prevRewindPending,
    prevLastOutcome,
    prevLastSummary,
    prevSummaryKey,
    preRewindSnap: fileRes.preRewindSnap,
    postRewindSnap: fileRes.postRewindSnap || null,
    appliedFiles: fileRes.restored,
    failedFiles: fileRes.failed,
    skippedExternal: fileRes.skippedExternal,
    harnessActions,
  };
  writeRewindBackup(store.dir, s.id, backup);

  const entry = {
    id: rewindId,
    at: now,
    targetTurnId: target.id,
    targetText: backup.targetText,
    mode,
    turnsDropped: droppedTurns.length,
    filesRestored: fileRes.restored.length,
    filesFailed: fileRes.failed.length,
    skippedExternal: fileRes.skippedExternal.length,
    afterTurnId: s.turns.length ? s.turns[s.turns.length - 1].id : null,
    turnCount: s.turns.length,
    undone: false,
    undoneAt: null,
    harnessActions,
  };
  s.rewinds = [...(Array.isArray(s.rewinds) ? s.rewinds : []), entry].slice(-MAX_REWIND_LOG);
  s.rewindSeq = (s.rewindSeq || 0) + 1;
  s.updatedAt = now;

  if (store.disk && store.disk.is2(s)) store.disk.rewound(s);
  else store.save(s, true);
  store.broadcast(s);

  return {
    ok: true,
    rewind: entry,
    restored: fileRes.restored,
    failed: fileRes.failed,
    skippedExternal: fileRes.skippedExternal,
    harnessActions,
    session: store.meta(s),
  };
}

// 1-click Undo: restores files from preRewindSnap and re-attaches dropped turns/messages/harnessSessions.
export async function undoSessionRewind(store, sessionId, { rewindId, allowExternal = false } = {}) {
  const s = store.get(sessionId);
  disallowSpecial(s);
  const backup = readRewindBackup(store.dir, s.id, String(rewindId || ''));
  if (!backup) throw makeHttpError(404, 'Rewind backup not found');
  if (backup.undone) throw makeHttpError(409, 'This rewind was already undone');

  const needsFiles = backup.mode === 'both' || backup.mode === 'files';
  const needsConvo = backup.mode === 'both' || backup.mode === 'conversation';

  const conflict = await rewindConflictOf(store, s.id, { needsFiles });
  if (conflict) {
    const names = conflict.sessions.map((x) => `#${x.seq} ${x.title}`).join(', ');
    const msgText = conflict.code === 'selfRunning'
      ? 'This session is currently running. Stop the turn before undoing rewind.'
      : `Another session is running in the same folder (${names}). Stop it before undoing file changes.`;
    throw makeHttpError(409, msgText, { code: conflict.code, conflict });
  }

  if (store.disk && typeof store.disk.idle === 'function') await store.disk.idle(s.id);

  // Guard against conversation divergence: refuse Undo if new turns or another conversation rewind happened afterward.
  const row = Array.isArray(s.rewinds) && s.rewinds.find(r => r.id === backup.id);
  const expected = backup.postRewindTurnIds;
  // Keep the full backup check for damaged histories and entries evicted from the log.
  if (!isRewindEntryUndoable(s, row || backup) || (needsConvo && Array.isArray(expected) &&
      (s.turns.length !== expected.length || s.turns.some((t, i) => t.id !== expected[i])))) {
    throw makeHttpError(409, 'Cannot undo this rewind because new turns or another rewind changed the conversation afterward.', { code: 'turnsChanged' });
  }

  let fileRes = { ok: true, restored: [], failed: [], skippedExternal: [] };
  if (needsFiles && backup.preRewindSnap) {
    fileRes = await undoFileRewind({
      sessionsDir: store.dir,
      sessionId: s.id,
      rewindId: backup.id,
      workspace: s.workspace,
      preRewindSnap: backup.preRewindSnap,
      postRewindSnap: backup.postRewindSnap || null,
      appliedFiles: Array.isArray(backup.appliedFiles) ? backup.appliedFiles : null,
      allowExternal,
    });
  }

  const restoreTurns = [];
  if (needsConvo) {
    const form2 = store.disk && store.disk.is2(s);
    const existingIds = new Set(s.turns.map((t) => t.id));
    for (const fullTurn of backup.droppedTurns || []) {
      if (!fullTurn || existingIds.has(fullTurn.id)) continue;
      restoreTurns.push(fullTurn);
      s.turns.push(form2 ? rowOfTurn(fullTurn) : fullTurn);
    }
    s.messages = Array.isArray(backup.prevMessages) ? backup.prevMessages.slice() : s.messages;
    s.harnessSessions = { ...(backup.prevHarnessSessions || {}) };
    s.rewindPending = backup.prevRewindPending ? JSON.parse(JSON.stringify(backup.prevRewindPending)) : {};
    s.lastOutcome = backup.prevLastOutcome || null;
    s.lastSummary = backup.prevLastSummary || '';
    s.summaryKey = backup.prevSummaryKey || null;
  }

  const now = Date.now();
  backup.undone = true;
  backup.undoneAt = now;
  writeRewindBackup(store.dir, s.id, backup);

  if (row) {
    row.undone = true;
    row.undoneAt = now;
  }
  s.rewindSeq = (s.rewindSeq || 0) + 1;
  s.updatedAt = now;

  if (store.disk && store.disk.is2(s)) store.disk.rewound(s, { restoreTurns });
  else store.save(s, true);
  store.broadcast(s);

  return {
    ok: true,
    rewindId: backup.id,
    restored: fileRes.restored,
    failed: fileRes.failed,
    skippedExternal: fileRes.skippedExternal || [],
    turnsRestored: restoreTurns.length,
    session: store.meta(s),
  };
}
