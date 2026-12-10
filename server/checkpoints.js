// Turn-boundary file checkpoints and rewind engine (Phase 2: /rewind).
// Reuses server/outcome.js (placeOf, snapshot, changesBetween, restoreChange) so both git repositories and non-git
// folders share one fast, safe snapshot/restore layer without touching .git or calling git through a shell.
//
// Files stored per session under <sessionsDir>/<sessionId>/:
//   checkpoints/<turnId>.json   before/after snapshots + changed file summary for one turn
//   rewinds/<rewindId>.json     pre-rewind backup (snapshot + dropped turns/messages/harnessSessions) for 1-click Undo
//   rewinds/<rewindId>-trash/   newly created files moved aside during restore (never hard-deleted)
//
// Blobs live in outcome.js's content-addressed store (DATA_DIR/outcome/<placeId>/blobs) and are protected from
// pruneBlobs() by registerBlobKeeper() while any active checkpoint or rewind backup references them.
import fs from 'node:fs';
import path from 'node:path';
import { placeOf, snapshot, changesBetween, restoreChange, registerBlobKeeper, hasBlob, OUTCOME_LIMITS } from './outcome.js';
import { writeAtomic, validId } from './session-files.js';

export const CHECKPOINT_MAX_TURNS = 50;
export const CHECKPOINT_MAX_DAYS = 7;
const DAY_MS = 86400000;

// In-process blob-pin registry (sessionsDir → Set of watched session dirs, scanned on pruneBlobs)
const watchedSessionDirs = new Set();
// Lightweight per-file pinned-hash cache: resolvedSessionsDir → Map<filePath, { sig, hashes }>
const pinnedCacheByDir = new Map();
const pinnedCacheStats = { hits: 0, misses: 0 };

function invalidatePinnedFile(filePath) {
  if (!filePath) return;
  const target = path.resolve(filePath);
  for (const cache of pinnedCacheByDir.values()) cache.delete(target);
}

function collectHashesFromSnap(snap, out) {
  if (!snap || typeof snap !== 'object') return;
  if (snap.files && typeof snap.files === 'object') {
    const entries = snap.files instanceof Map ? snap.files.values() : Object.values(snap.files);
    for (const f of entries) if (f && typeof f.hash === 'string' && f.hash) out.add(f.hash);
  }
}

export function collectPinnedHashes(sessionsDir) {
  const out = new Set();
  if (!sessionsDir) return out;
  const root = path.resolve(sessionsDir);
  let dirs = [];
  try {
    dirs = fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    pinnedCacheByDir.delete(root);
    return out;
  }
  let fileCache = pinnedCacheByDir.get(root);
  if (!fileCache) {
    fileCache = new Map();
    pinnedCacheByDir.set(root, fileCache);
  }
  const seen = new Set();
  for (const sid of dirs) {
    for (const sub of ['checkpoints', 'rewinds']) {
      const folder = path.join(root, sid, sub);
      let files = [];
      try {
        files = fs.readdirSync(folder).filter((f) => f.endsWith('.json'));
      } catch {
        continue;
      }
      for (const f of files) {
        const filePath = path.join(folder, f);
        let st;
        try {
          st = fs.statSync(filePath);
        } catch {
          continue;
        }
        seen.add(filePath);
        const sig = `${st.mtimeMs}:${st.ctimeMs}:${st.size}:${st.ino}`;
        const cached = fileCache.get(filePath);
        if (cached && cached.sig === sig) {
          pinnedCacheStats.hits++;
          for (const h of cached.hashes) out.add(h);
          continue;
        }
        pinnedCacheStats.misses++;
        const local = new Set();
        try {
          const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
          collectHashesFromSnap(data && data.before, local);
          collectHashesFromSnap(data && data.after, local);
          collectHashesFromSnap(data && data.preRewindSnap, local);
        } catch {
          /* ignore corrupt entry */
        }
        const hashes = [...local];
        fileCache.set(filePath, { sig, hashes });
        for (const h of hashes) out.add(h);
      }
    }
  }
  for (const k of fileCache.keys()) {
    if (!seen.has(k)) fileCache.delete(k);
  }
  return out;
}

export function pinnedHashCacheStats() {
  let files = 0;
  for (const c of pinnedCacheByDir.values()) files += c.size;
  return { dirs: pinnedCacheByDir.size, files, hits: pinnedCacheStats.hits, misses: pinnedCacheStats.misses };
}

registerBlobKeeper(() => {
  const keep = new Set();
  for (const dir of watchedSessionDirs) {
    for (const h of collectPinnedHashes(dir)) keep.add(h);
  }
  return keep;
});

export function watchSessionsDir(sessionsDir) {
  if (sessionsDir) watchedSessionDirs.add(path.resolve(sessionsDir));
}

// ── snapshot JSON serialization (Map ↔ plain object) ─────────────────────
export function serializeSnap(snap) {
  if (!snap) return null;
  if (snap.kind === 'tree') return { kind: 'tree', top: snap.top, at: snap.at, tree: snap.tree };
  if (snap.kind === 'git') {
    return {
      kind: 'git',
      top: snap.top,
      at: snap.at,
      head: snap.head || null,
      status: snap.status instanceof Map ? Object.fromEntries(snap.status) : { ...(snap.status || {}) },
      files: snap.files instanceof Map ? Object.fromEntries(snap.files) : { ...(snap.files || {}) },
      partial: !!snap.partial,
    };
  }
  return null;
}

export function deserializeSnap(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (raw.kind === 'tree') return { kind: 'tree', top: raw.top, at: raw.at, tree: raw.tree };
  if (raw.kind === 'git') {
    return {
      kind: 'git',
      top: raw.top,
      at: raw.at,
      head: raw.head || null,
      status: raw.status instanceof Map ? raw.status : new Map(Object.entries(raw.status || {})),
      files: raw.files instanceof Map ? raw.files : new Map(Object.entries(raw.files || {})),
      partial: !!raw.partial,
    };
  }
  return null;
}

// ── paths ────────────────────────────────────────────────────────────────
export const checkpointsDirOf = (sessionsDir, sessionId) => path.join(sessionsDir, sessionId, 'checkpoints');
export const checkpointFileOf = (sessionsDir, sessionId, turnId) => path.join(checkpointsDirOf(sessionsDir, sessionId), `${turnId}.json`);
export const rewindsDirOf = (sessionsDir, sessionId) => path.join(sessionsDir, sessionId, 'rewinds');
export const rewindFileOf = (sessionsDir, sessionId, rewindId) => path.join(rewindsDirOf(sessionsDir, sessionId), `${rewindId}.json`);
export const rewindTrashOf = (sessionsDir, sessionId, rewindId) => path.join(rewindsDirOf(sessionsDir, sessionId), `${rewindId}-trash`);

// ── capture before / after a turn ────────────────────────────────────────
// Taken right before a turn starts; returns an in-memory handle passed to captureAfter() when the turn finishes.
export async function captureBefore(sessionsDir, sessionId, turnId, workspace) {
  watchSessionsDir(sessionsDir);
  if (!workspace || !validId(sessionId) || !validId(turnId)) return null;
  const pl = await placeOf(workspace);
  const createdAt = Date.now();
  if (!pl || pl.kind === 'off') {
    const rec = {
      version: 1,
      turnId,
      createdAt,
      place: { kind: 'off', why: (pl && pl.why) || 'off', top: workspace },
      before: null,
      after: null,
      changedFiles: [],
      offReason: (pl && pl.why) || 'off',
    };
    try {
      const p = checkpointFileOf(sessionsDir, sessionId, turnId);
      writeAtomic(p, JSON.stringify(rec));
      invalidatePinnedFile(p);
    } catch {
      /* non-fatal */
    }
    return { pl, rec, beforeSnap: null };
  }
  const beforeSnap = await snapshot(pl, { store: true });
  const rec = {
    version: 1,
    turnId,
    createdAt,
    place: { kind: pl.kind, top: pl.top, key: pl.key },
    before: serializeSnap(beforeSnap),
    after: null,
    changedFiles: [],
    offReason: beforeSnap ? null : 'snapshotFailed',
  };
  try {
    const p = checkpointFileOf(sessionsDir, sessionId, turnId);
    writeAtomic(p, JSON.stringify(rec));
    invalidatePinnedFile(p);
  } catch {
    /* non-fatal */
  }
  return { pl, rec, beforeSnap };
}

// Taken right after a turn finishes (before finish() persists rec): computes the files changed during this turn,
// saves the completed checkpoint file, prunes old checkpoints, and returns a compact summary for the turn record.
export async function captureAfter(sessionsDir, sessionId, turnId, handle) {
  if (!handle || !handle.rec) return null;
  const { pl, rec, beforeSnap } = handle;
  if (!pl || pl.kind === 'off' || !beforeSnap) {
    return { ok: false, changed: 0, files: [], reason: rec.offReason || (pl && pl.why) || 'off' };
  }
  let afterSnap = null;
  let changed = [];
  try {
    afterSnap = await snapshot(pl, { store: false });
    if (afterSnap) {
      const diffs = await changesBetween(pl, beforeSnap, afterSnap);
      changed = diffs.map((d) => ({ rel: d.rel, status: d.status }));
    }
  } catch {
    afterSnap = null;
  }
  rec.after = serializeSnap(afterSnap);
  rec.changedFiles = changed.slice(0, 500);
  try {
    const p = checkpointFileOf(sessionsDir, sessionId, turnId);
    writeAtomic(p, JSON.stringify(rec));
    invalidatePinnedFile(p);
    pruneSessionCheckpoints(sessionsDir, sessionId);
  } catch {
    /* non-fatal */
  }
  return {
    ok: true,
    changed: changed.length,
    files: changed.slice(0, 30).map((c) => c.rel),
  };
}

export function readCheckpoint(sessionsDir, sessionId, turnId) {
  if (!validId(sessionId) || !validId(turnId)) return null;
  try {
    return JSON.parse(fs.readFileSync(checkpointFileOf(sessionsDir, sessionId, turnId), 'utf8'));
  } catch {
    return null;
  }
}

export function pruneSessionCheckpoints(sessionsDir, sessionId, { maxTurns = CHECKPOINT_MAX_TURNS, maxDays = CHECKPOINT_MAX_DAYS, now = Date.now() } = {}) {
  const dir = checkpointsDirOf(sessionsDir, sessionId);
  let files = [];
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
  } catch {
    return [];
  }
  const items = [];
  for (const f of files) {
    const p = path.join(dir, f);
    let at = 0;
    try {
      const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
      at = Number(raw && raw.createdAt) || fs.statSync(p).mtimeMs;
    } catch {
      try {
        at = fs.statSync(p).mtimeMs;
      } catch {
        continue;
      }
    }
    items.push({ file: f, path: p, at });
  }
  items.sort((a, b) => b.at - a.at); // newest first
  const cutoff = now - maxDays * DAY_MS;
  const removed = [];
  items.forEach((it, i) => {
    if (i >= maxTurns || it.at < cutoff) {
      try {
        fs.rmSync(it.path, { force: true });
        invalidatePinnedFile(it.path);
        removed.push(it.file);
      } catch {
        /* ignore */
      }
    }
  });
  return removed;
}

// ── rewind plan & execution ──────────────────────────────────────────────
// Compare targetTurn's beforeSnap against current workspace, separating files modified after the last recorded turn
// (external edits by user/other processes) and files over OUTCOME_LIMITS.bigBytes / missing blobs.
export async function planFileRewind({ sessionsDir, sessionId, workspace, targetTurnId, latestTurnIds = [] }) {
  watchSessionsDir(sessionsDir);
  if (!workspace) return { ok: false, reason: 'noWorkspace', restore: [], external: [], skipped: [] };
  const cp = readCheckpoint(sessionsDir, sessionId, targetTurnId);
  if (!cp) return { ok: false, reason: 'noCheckpoint', restore: [], external: [], skipped: [] };
  if (cp.offReason || !cp.before) return { ok: false, reason: cp.offReason || 'off', restore: [], external: [], skipped: [] };

  const pl = await placeOf(workspace);
  if (!pl || pl.kind === 'off') return { ok: false, reason: (pl && pl.why) || 'off', restore: [], external: [], skipped: [] };
  if (pl.kind !== cp.before.kind) return { ok: false, reason: 'placeChanged', restore: [], external: [], skipped: [] };

  const targetBefore = deserializeSnap(cp.before);
  const curSnap = await snapshot(pl, { store: false });
  if (!curSnap) return { ok: false, reason: 'snapshotFailed', restore: [], external: [], skipped: [] };

  // Find the most recent afterSnap among turns >= targetTurn (used to detect edits made after the AI finished)
  let expectedAfter = null;
  for (let i = latestTurnIds.length - 1; i >= 0; i--) {
    const c = readCheckpoint(sessionsDir, sessionId, latestTurnIds[i]);
    if (c && c.after && c.after.kind === pl.kind) {
      expectedAfter = deserializeSnap(c.after);
      break;
    }
  }
  if (!expectedAfter && cp.after && cp.after.kind === pl.kind) expectedAfter = deserializeSnap(cp.after);

  const totalDiff = await changesBetween(pl, targetBefore, curSnap);
  // If no post-turn `after` snapshot exists (e.g. a crashed/aborted turn), we cannot tell AI edits apart from
  // manual user edits: treat all diffs conservatively as `external` so nothing is silently overwritten.
  const missingAfter = !expectedAfter;
  const afterToNow = expectedAfter ? await changesBetween(pl, expectedAfter, curSnap) : [];
  const externalSet = new Set(afterToNow.map((c) => c.rel));

  const restore = [];
  const external = [];
  const skipped = [];
  for (const c of totalDiff) {
    if ((c.from && c.from.big) || (c.to && c.to.big)) {
      skipped.push({ rel: c.rel, status: c.status, reason: 'big', limitMB: Math.round(OUTCOME_LIMITS.bigBytes / (1024 * 1024)) });
      continue;
    }
    if (c.from && c.from.hash && !hasBlob(pl, c.from.hash)) {
      skipped.push({ rel: c.rel, status: c.status, reason: 'missingBlob' });
      continue;
    }
    if (missingAfter || externalSet.has(c.rel)) {
      external.push({ rel: c.rel, status: c.status, _change: c });
    } else {
      restore.push({ rel: c.rel, status: c.status, _change: c });
    }
  }

  return {
    ok: true,
    reason: null,
    missingAfter,
    pl,
    targetBefore,
    restore,
    external,
    skipped,
  };
}

export function publicPlan(plan) {
  return {
    ok: !!plan.ok,
    reason: plan.reason || null,
    ...(plan.missingAfter ? { missingAfter: true } : {}),
    restore: (plan.restore || []).map(({ rel, status }) => ({ rel, status })),
    external: (plan.external || []).map(({ rel, status }) => ({ rel, status })),
    skipped: (plan.skipped || []).map(({ rel, status, reason, limitMB }) => ({ rel, status, reason, ...(limitMB ? { limitMB } : {}) })),
  };
}

// Restores files in plan.restore + any files in plan.external explicitly listed in allowExternal.
// Captures a pre-rewind snapshot (with store: true) right before touching disk so 1-click Undo can restore everything,
// and a post-rewind snapshot (with store: false) afterward so Undo can detect later manual edits.
export async function applyFileRewind({ sessionsDir, sessionId, rewindId, plan, allowExternal = [] }) {
  if (!plan || !plan.ok || !plan.pl) return { ok: false, preRewindSnap: null, postRewindSnap: null, restored: [], failed: [], skippedExternal: [] };
  const pl = plan.pl;
  const allowSet = new Set((Array.isArray(allowExternal) ? allowExternal : []).map(String));
  const preRewindSnap = await snapshot(pl, { store: true });
  const trash = rewindTrashOf(sessionsDir, sessionId, rewindId);
  const toApply = [...plan.restore, ...plan.external.filter((x) => allowSet.has(x.rel))];
  const skippedExternal = plan.external.filter((x) => !allowSet.has(x.rel)).map((x) => x.rel);
  const restored = [];
  const failed = [];
  for (const item of toApply) {
    const r = await restoreChange(pl, item._change, { trash });
    if (r.ok) restored.push({ rel: item.rel, status: item.status, how: r.how });
    else failed.push({ rel: item.rel, status: item.status, error: r.error || 'restoreFailed' });
  }
  const postRewindSnap = await snapshot(pl, { store: false }).catch(() => null);
  return {
    ok: true,
    preRewindSnap: serializeSnap(preRewindSnap),
    postRewindSnap: serializeSnap(postRewindSnap),
    restored,
    failed,
    skippedExternal,
  };
}

// Reverts files back to the preRewindSnap saved right before a rewind ran.
// Files modified after postRewindSnap (manual edits made after the rewind) are skipped unless allowed via allowExternal.
export async function undoFileRewind({ sessionsDir, sessionId, rewindId, workspace, preRewindSnap, postRewindSnap = null, appliedFiles = null, allowExternal = false }) {
  if (!preRewindSnap || !workspace) return { ok: false, restored: [], failed: [], skippedExternal: [] };
  const pl = await placeOf(workspace);
  if (!pl || pl.kind === 'off' || pl.kind !== preRewindSnap.kind) return { ok: false, restored: [], failed: [], skippedExternal: [] };
  const before = deserializeSnap(preRewindSnap);
  const cur = await snapshot(pl, { store: false });
  if (!cur) return { ok: false, restored: [], failed: [], skippedExternal: [] };
  const diffs = await changesBetween(pl, before, cur);

  let externalSet = new Set();
  if (postRewindSnap && postRewindSnap.kind === pl.kind) {
    const afterRewind = deserializeSnap(postRewindSnap);
    const postToNow = await changesBetween(pl, afterRewind, cur);
    externalSet = new Set(postToNow.map((c) => c.rel));
  } else if (Array.isArray(appliedFiles)) {
    const appliedSet = new Set(appliedFiles.map((f) => (typeof f === 'string' ? f : f && f.rel)).filter(Boolean));
    externalSet = new Set(diffs.filter((c) => !appliedSet.has(c.rel)).map((c) => c.rel));
  }

  const allowAll = allowExternal === true;
  const allowSet = !allowAll && Array.isArray(allowExternal) ? new Set(allowExternal.map(String)) : null;
  const trash = path.join(rewindsDirOf(sessionsDir, sessionId), `${rewindId}-undo-trash`);
  const restored = [];
  const failed = [];
  const skippedExternal = [];
  for (const c of diffs) {
    if ((c.from && c.from.big) || (c.to && c.to.big)) {
      failed.push({ rel: c.rel, status: c.status, error: 'big' });
      continue;
    }
    if (externalSet.has(c.rel) && !allowAll && !(allowSet && allowSet.has(c.rel))) {
      skippedExternal.push(c.rel);
      continue;
    }
    const r = await restoreChange(pl, c, { trash });
    if (r.ok) restored.push({ rel: c.rel, status: c.status, how: r.how });
    else failed.push({ rel: c.rel, status: c.status, error: r.error || 'restoreFailed' });
  }
  return { ok: true, restored, failed, skippedExternal };
}

// ── rewind backup record I/O ─────────────────────────────────────────────
export function writeRewindBackup(sessionsDir, sessionId, record) {
  watchSessionsDir(sessionsDir);
  const p = rewindFileOf(sessionsDir, sessionId, record.id);
  writeAtomic(p, JSON.stringify(record));
  invalidatePinnedFile(p);
}

export function readRewindBackup(sessionsDir, sessionId, rewindId) {
  if (!validId(sessionId) || !validId(rewindId)) return null;
  try {
    return JSON.parse(fs.readFileSync(rewindFileOf(sessionsDir, sessionId, rewindId), 'utf8'));
  } catch {
    return null;
  }
}
