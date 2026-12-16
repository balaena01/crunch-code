// Per-worker Crunch Mouse window watch and selective wake for Swarm (server/swarm/run.js).
//
// Lets a Swarm agent wait idly (0 AI turns) until its own assigned window matches a generic
// UI-tree or pixel-digest condition, then wakes ONLY that agent with a fresh observation reference.
// Never hardcodes turn order or app-specific workflows, never injects input, never saves images,
// and never calls Mouse resume() or resets emergency_stop.
import { normalizeUiTree, swarmMouseAgentId } from '../computer-use.js';
import { windowKey } from '../computer-use-mcp.js';

export { normalizeUiTree };

const MAX_TERMS = 10;
const MAX_TERM_LEN = 120;
const MAX_CONTEXT_LEN = 120;

const DEFAULT_TIMEOUT_SEC = 120;
const MIN_TIMEOUT_SEC = 5;
const MAX_TIMEOUT_SEC = 600;

const DEFAULT_MIN_POLL_MS = 500;
const DEFAULT_MAX_POLL_MS = 4000;
const DEFAULT_PAUSED_POLL_MS = 5000;
const DEFAULT_NUDGE_DELAY_MS = 180;
const DEFAULT_MIN_CHECK_GAP_MS = 150;

function cleanStr(v, maxLen) {
  return String(v == null ? '' : v)
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function cleanTermList(raw) {
  if (raw == null) return [];
  const arr = Array.isArray(raw) ? raw : [raw];
  const out = [];
  for (const item of arr) {
    if (out.length >= MAX_TERMS) break;
    const s = cleanStr(item, MAX_TERM_LEN);
    if (s) out.push(s);
  }
  return out;
}

function testMs(envKey, fallback, minVal) {
  if (process.env.CRUNCH_TEST_HOOKS !== '1') return fallback;
  const n = Number(process.env[envKey]);
  return Number.isFinite(n) && n >= minVal ? Math.round(n) : fallback;
}

// Compare an observation against a watch baseline without confusing compact=true vs compact=false format switches.
function hasStateChanged(watch, norm) {
  if (watch.observe === 'pixel') {
    return !!(watch.baselineDigest && norm.digest && norm.digest !== watch.baselineDigest);
  }
  if (watch.baselineFullDigest && norm.fullDigest) {
    return norm.fullDigest !== watch.baselineFullDigest;
  }
  if (watch.baselineCompactDigest && norm.compactDigest) {
    return norm.compactDigest !== watch.baselineCompactDigest;
  }
  if (watch.baselineDigest && norm.digest) {
    return norm.digest !== watch.baselineDigest;
  }
  return false;
}

export function evaluateWatch(watch, norm) {
  if (watch.requireChange && !hasStateChanged(watch, norm)) {
    return { matched: false, reason: 'unchanged' };
  }
  if (watch.observe === 'pixel') {
    return { matched: true, summary: 'pixel_digest changed' };
  }
  const hay = norm.haystack || '';
  for (const ex of watch.excludeText) {
    if (hay.includes(ex.toLowerCase())) return { matched: false, reason: 'excluded' };
  }
  for (const term of watch.matchAll) {
    if (!hay.includes(term.toLowerCase())) return { matched: false, reason: 'missing_all' };
  }
  if (watch.matchAny.length > 0 && !watch.matchAny.some((term) => hay.includes(term.toLowerCase()))) {
    return { matched: false, reason: 'missing_any' };
  }
  let matchedElementId = null;
  if (watch.enabledElement) {
    const needle = watch.enabledElement.toLowerCase();
    // Require explicit enabled===true and visible (offscreen===false, non-empty rect).
    // Unknown enabled/offscreen (such as Rust compact=true elements), disabled, or offscreen elements never match.
    const hit = (norm.entries || []).find((e) => (
      e.enabled === true &&
      e.offscreen === false &&
      e.hasRect !== false &&
      (
        e.name.toLowerCase().includes(needle) ||
        e.value.toLowerCase().includes(needle) ||
        e.id.toLowerCase().includes(needle) ||
        (e.automationId && e.automationId.toLowerCase().includes(needle))
      )
    ));
    if (!hit) return { matched: false, reason: 'element_not_ready' };
    matchedElementId = hit.id || null;
  }
  const parts = [];
  if (watch.matchAll.length) parts.push(`match_all(${watch.matchAll.length})`);
  if (watch.matchAny.length) parts.push('match_any');
  if (watch.enabledElement) parts.push('enabled_element');
  if (watch.requireChange) parts.push('state_changed');
  return { matched: true, matchedElementId, summary: parts.join(' + ') || 'matched' };
}

export class SwarmWindowWatcher {
  constructor(swarm) {
    this.swarm = swarm;
    this.mouse = swarm.host?.mouse || null;
    this.watches = new Map(); // workerId (A..E) -> watch record
    this._armGen = new Map(); // workerId -> monotonic arm generation (prevents stale in-flight arm overwrites)
    this._seq = 0;
    this._stopped = false;
    this._unsubAction = this.mouse && typeof this.mouse.addActionListener === 'function'
      ? this.mouse.addActionListener((info) => this._onMouseAction(info))
      : () => {};
  }

  _bumpArmGen(workerId) {
    const next = (this._armGen.get(workerId) || 0) + 1;
    this._armGen.set(workerId, next);
    return next;
  }

  _swarmStopped() {
    return this._stopped || this.swarm.ending || this.swarm.over || this.swarm.stopped || this.swarm.suspended || this.swarm.ac.signal.aborted;
  }

  _timing() {
    const minPollMs = testMs('CRUNCH_TEST_SWARM_WATCH_POLL_MS', DEFAULT_MIN_POLL_MS, 20);
    const maxPollMs = Math.max(minPollMs, testMs('CRUNCH_TEST_SWARM_WATCH_MAX_POLL_MS', DEFAULT_MAX_POLL_MS, minPollMs));
    const pausedPollMs = Math.max(maxPollMs, testMs('CRUNCH_TEST_SWARM_WATCH_PAUSED_MS', DEFAULT_PAUSED_POLL_MS, maxPollMs));
    const nudgeDelayMs = testMs('CRUNCH_TEST_SWARM_WATCH_NUDGE_MS', DEFAULT_NUDGE_DELAY_MS, 10);
    const minCheckGapMs = testMs('CRUNCH_TEST_SWARM_WATCH_GAP_MS', DEFAULT_MIN_CHECK_GAP_MS, 10);
    return { minPollMs, maxPollMs, pausedPollMs, nudgeDelayMs, minCheckGapMs };
  }

  mouseAgentIdFor(workerId) {
    return swarmMouseAgentId({
      sessionId: this.swarm.sessionId,
      runId: this.swarm.id,
      agentId: workerId,
    });
  }

  hasArmedWatch(workerId) {
    const w = this.watches.get(workerId);
    return !!(w && (w.state === 'armed' || w.state === 'watching'));
  }

  isWatching(workerId) {
    const w = this.watches.get(workerId);
    return !!(w && w.state === 'watching');
  }

  hasActive() {
    for (const w of this.watches.values()) {
      if (w.state === 'armed' || w.state === 'watching') return true;
    }
    return false;
  }

  viewFor(workerId) {
    const w = this.watches.get(workerId);
    if (!w) return null;
    return {
      watch_id: w.watchId,
      window_id: w.windowId,
      observe: w.observe,
      state: w.blocked ? `blocked:${w.blocked}` : w.state,
      ...(w.context ? { context: w.context } : {}),
    };
  }

  _clearTimer(w) {
    if (w && w.timer) {
      clearTimeout(w.timer);
      w.timer = null;
    }
  }

  cancel(workerId, reason = 'cancelled') {
    this._bumpArmGen(workerId);
    const w = this.watches.get(workerId);
    if (!w) return false;
    this._clearTimer(w);
    w.state = 'cancelled';
    this.watches.delete(workerId);
    this.swarm.emit({
      type: 'swarm.watch',
      agent: workerId,
      watchId: w.watchId,
      windowId: w.windowId,
      state: 'cancelled',
      reason,
      ...(w.context ? { context: w.context } : {}),
    });
    return true;
  }

  stopAll() {
    this._stopped = true;
    for (const id of this._armGen.keys()) this._bumpArmGen(id);
    try {
      this._unsubAction();
    } catch {
      /* ignore */
    }
    this._unsubAction = () => {};
    for (const w of this.watches.values()) {
      this._clearTimer(w);
      w.state = 'cancelled';
    }
    this.watches.clear();
  }

  onAgentTurnStart(workerId) {
    // Disarm any prior watch and invalidate any in-flight arm() from a previous turn.
    this._bumpArmGen(workerId);
    if (this.watches.has(workerId)) {
      this.cancel(workerId, 'turn_started');
    }
  }

  onAgentIdle(workerId) {
    if (this._swarmStopped()) return;
    const w = this.watches.get(workerId);
    if (!w) {
      // Invalidate any lingering in-flight arm() from the turn that just ended.
      this._bumpArmGen(workerId);
      return;
    }
    const agent = this.swarm.agent(workerId);
    if (!agent || w.state !== 'armed' || w.armedTurn !== agent.turnN) {
      this.cancel(workerId, 'stale');
      return;
    }
    w.state = 'watching';
    const { minPollMs } = this._timing();
    w.delayMs = minPollMs;
    const left = w.deadline - Date.now();
    if (left <= 0) {
      this._expireWatch(w, agent);
      return;
    }
    this._scheduleWatch(w, Math.min(minPollMs, left));
  }

  _onMouseAction(info) {
    if (this._swarmStopped() || !info) return;
    const actKey = windowKey(info.windowId);
    if (actKey && (info.name === 'unassign_window' || info.name === 'assign_window')) {
      for (const w of [...this.watches.values()]) {
        if (w.windowKey !== actKey) continue;
        if (w.state === 'watching' || info.name === 'unassign_window' || info.agentId !== w.mouseAgentId) {
          this.cancel(w.workerId, 'reassigned');
          const ag = this.swarm.agent(w.workerId);
          if (ag) {
            ag.addNote('info', `Window watch ${w.watchId} on ${w.windowId} stopped (reassigned).`, { watchId: w.watchId, windowId: w.windowId });
          }
          this.swarm.schedule();
        }
      }
    }
    if (info.swarm?.runId !== this.swarm.id) return;
    const { minPollMs, nudgeDelayMs, minCheckGapMs } = this._timing();
    const now = Date.now();
    for (const w of this.watches.values()) {
      if (w.state === 'armed' && info.agentId === w.mouseAgentId && w.requireChange) {
        w.needsBaseline = true;
        continue;
      }
      if (w.state !== 'watching' || w.blocked) continue;
      // Nudge waiting workers promptly after another worker acts, with a short settle delay and rate cap.
      w.delayMs = minPollMs;
      if (w.inFlight) {
        w.pendingNudge = true;
        continue;
      }
      const earliest = Math.max(nudgeDelayMs, (w.lastPollAt + minCheckGapMs) - now);
      const left = Math.max(0, w.deadline - now);
      this._scheduleWatch(w, Math.min(earliest, left));
    }
  }

  _scheduleWatch(w, delayMs) {
    if (this._swarmStopped() || this.watches.get(w.workerId) !== w || w.state !== 'watching') return;
    this._clearTimer(w);
    const wait = Math.max(10, Math.round(delayMs));
    w.timer = setTimeout(() => {
      w.timer = null;
      this._poll(w).catch(() => {});
    }, wait);
    if (w.timer.unref) w.timer.unref();
  }

  async arm(agent, args = {}) {
    if (args && args.cancel === true) {
      const had = this.cancel(agent.id, 'requested');
      return {
        ok: true,
        summary: had ? 'watch cancelled' : 'no active watch',
        output: had ? 'Your window watch was cancelled.' : 'You had no active window watch.',
      };
    }
    if (this._swarmStopped()) {
      return { ok: false, summary: 'swarm ending', output: 'The Swarm is ending. End your turn.' };
    }
    if (!this.mouse) {
      return { ok: false, summary: 'mouse unavailable', output: 'Crunch Mouse is not connected to this Swarm.' };
    }
    const mouseAgentId = this.mouseAgentIdFor(agent.id);
    if (!mouseAgentId) {
      return { ok: false, summary: 'invalid identity', output: 'Cannot arm window watch without a valid Swarm worker identity.' };
    }
    const windowId = cleanStr(args?.window_id, 128);
    const wKey = windowKey(windowId);
    if (!wKey) {
      return { ok: false, summary: 'invalid window_id', output: 'window_id must be a canonical crunch-mouse window ID assigned to you.' };
    }
    const assigned = this.mouse.getAssignedWindows(mouseAgentId);
    if (!assigned.some((x) => x.windowKey === wKey)) {
      return {
        ok: false,
        summary: 'window not owned',
        output: `Window ${windowId} is not assigned to Swarm worker ${agent.id}. Call assign_window first.`,
      };
    }
    const observe = args?.observe === 'pixel' ? 'pixel' : 'ui_tree';
    const matchAll = observe === 'ui_tree' ? cleanTermList(args?.match_all) : [];
    const matchAny = observe === 'ui_tree' ? cleanTermList(args?.match_any) : [];
    const excludeText = observe === 'ui_tree' ? cleanTermList(args?.exclude_text) : [];
    const enabledElement = observe === 'ui_tree' ? cleanStr(args?.enabled_element, MAX_TERM_LEN) : '';
    // Rust compact=true omits enabled/offscreen; fetch compact=false full tree whenever enabled_element is requested.
    const compact = observe === 'ui_tree' ? !enabledElement : true;
    const afterTreeId = observe === 'ui_tree' ? cleanStr(args?.after_tree_id, 80) : '';
    let priorDigests = null;
    if (afterTreeId) {
      priorDigests = typeof this.mouse.getObservationDigests === 'function'
        ? this.mouse.getObservationDigests(mouseAgentId, windowId, afterTreeId)
        : null;
      if (!priorDigests || (!priorDigests.compactDigest && !priorDigests.fullDigest)) {
        return {
          ok: false,
          summary: 'invalid after_tree_id',
          output: `after_tree_id "${afterTreeId}" does not match a valid observation of your assigned window ${windowId}.`,
        };
      }
    }
    const hasPredicate = matchAll.length > 0 || matchAny.length > 0 || excludeText.length > 0 || !!enabledElement;
    const requireChange = observe === 'pixel' || !!priorDigests
      ? true
      : (typeof args?.require_change === 'boolean' ? args.require_change : !hasPredicate);
    const context = cleanStr(args?.context, MAX_CONTEXT_LEN);

    let timeoutMs;
    if (process.env.CRUNCH_TEST_HOOKS === '1' && Number.isFinite(args?.timeout_ms) && args.timeout_ms >= 50) {
      timeoutMs = Math.min(MAX_TIMEOUT_SEC * 1000, Math.round(args.timeout_ms));
    } else {
      const rawSec = Number(args?.timeout_sec);
      const sec = Number.isFinite(rawSec)
        ? Math.max(MIN_TIMEOUT_SEC, Math.min(MAX_TIMEOUT_SEC, Math.round(rawSec)))
        : DEFAULT_TIMEOUT_SEC;
      timeoutMs = sec * 1000;
    }

    const armGen = this._bumpArmGen(agent.id);
    const startTurnN = agent.turnN;

    // Immediate read-only verification of ownership, stop/pause status, and baseline state.
    const obs = await this.mouse.observeForWatch({
      agentId: mouseAgentId,
      windowId,
      mode: observe,
      compact,
      timeoutMs: Math.min(3000, timeoutMs),
    });

    // Reject stale in-flight arm() if superseded by a newer arm, cancel, turn change, or Swarm stop.
    if (this._swarmStopped() || this._armGen.get(agent.id) !== armGen || agent.turnN !== startTurnN || agent.state !== 'working') {
      return {
        ok: false,
        summary: 'watch superseded',
        output: 'Window watch request was superseded before it could be armed.',
      };
    }

    if (obs.blocked) {
      const pauseHint = ['emergency_stop', 'human_paused', 'agent_paused'].includes(obs.blocked)
        ? ' Waiting cannot bypass or resume a pause or emergency stop; wait for explicit user instruction.'
        : '';
      return {
        ok: false,
        summary: `watch blocked (${obs.blocked})`,
        output: `Cannot arm window watch on ${windowId}: ${obs.blocked}.${pauseHint}`,
      };
    }
    if (observe === 'pixel' && obs.reason === 'no_pixel_digest') {
      return {
        ok: false,
        summary: 'no pixel_digest',
        output: 'Cannot arm pixel watch: crunch-mouse did not provide a valid u64 pixel_digest. Use observe="ui_tree" or inspect explicitly.',
      };
    }

    const armedAt = Date.now();
    const candidate = {
      watchId: `w-${this.swarm.id}-${agent.id}-${++this._seq}`,
      workerId: agent.id,
      mouseAgentId,
      windowId,
      windowKey: wKey,
      observe,
      compact,
      matchAll,
      matchAny,
      excludeText,
      enabledElement,
      requireChange,
      context,
      armedTurn: startTurnN,
      armedAt,
      deadline: armedAt + timeoutMs,
      baselineDigest: null,
      baselineFullDigest: null,
      baselineCompactDigest: null,
      baselineLockAtMs: obs.ok && obs.acquiredAtMs != null ? obs.acquiredAtMs : null,
      baselineCursorId: obs.ok && obs.cursorId ? obs.cursorId : null,
      needsBaseline: false,
      state: 'armed',
      blocked: null,
      lastBlocked: null,
      inFlight: false,
      pendingNudge: false,
      lastPollAt: armedAt,
      delayMs: this._timing().minPollMs,
      timer: null,
    };

    if (obs.ok) {
      const norm = observe === 'pixel'
        ? { digest: obs.pixelDigest }
        : normalizeUiTree(obs.tree);
      if (priorDigests) {
        // Compare against after_tree_id using matching projection (full vs full, or compact vs compact)
        // so switching compact=true -> compact=false never triggers a false change on the same screen.
        const probe = {
          ...candidate,
          baselineFullDigest: priorDigests.fullDigest,
          baselineCompactDigest: priorDigests.compactDigest,
          baselineDigest: priorDigests.digest,
        };
        const hit = evaluateWatch(probe, norm);
        if (hit.matched) {
          const ref = obs.treeId ? ` tree_id=${obs.treeId}` : obs.snapshotId ? ` snapshot_id=${obs.snapshotId}` : '';
          const elNote = hit.matchedElementId ? ` element_id=${hit.matchedElementId}` : '';
          return {
            ok: true,
            summary: 'already matched',
            output: `Condition already matched right now on ${windowId} (${hit.summary}${ref}${elNote}${context ? ` context=${context}` : ''}). Do not end your turn; verify the window and act now.`,
          };
        }
        // Not matched yet: keep full baseline from the fresh compact=false observation (when available) so a
        // subsequent disabled->enabled transition with identical text is detected as a real state change.
        candidate.baselineFullDigest = norm.fullDigest || priorDigests.fullDigest || null;
        candidate.baselineCompactDigest = priorDigests.compactDigest || norm.compactDigest || null;
        candidate.baselineDigest = candidate.baselineFullDigest || candidate.baselineCompactDigest || norm.digest;
      } else {
        candidate.baselineFullDigest = norm.fullDigest || null;
        candidate.baselineCompactDigest = norm.compactDigest || null;
        candidate.baselineDigest = norm.digest;
        if (!requireChange) {
          const hit = evaluateWatch(candidate, norm);
          if (hit.matched) {
            const ref = obs.treeId ? ` tree_id=${obs.treeId}` : obs.snapshotId ? ` snapshot_id=${obs.snapshotId}` : '';
            const elNote = hit.matchedElementId ? ` element_id=${hit.matchedElementId}` : '';
            return {
              ok: true,
              summary: 'already matched',
              output: `Condition already matched right now on ${windowId} (${hit.summary}${ref}${elNote}${context ? ` context=${context}` : ''}). Do not end your turn; verify the window and act now.`,
            };
          }
        }
      }
    } else if (requireChange) {
      if (priorDigests) {
        candidate.baselineFullDigest = priorDigests.fullDigest || null;
        candidate.baselineCompactDigest = priorDigests.compactDigest || null;
        candidate.baselineDigest = priorDigests.digest || null;
      } else {
        // Uncertain/observe_only at arm time: capture baseline on the first clean observation before matching changes.
        candidate.needsBaseline = true;
      }
    }

    // Replace any previous watch for this worker without invalidating this arm generation.
    const prev = this.watches.get(agent.id);
    if (prev) {
      this._clearTimer(prev);
      prev.state = 'cancelled';
      this.watches.delete(agent.id);
      this.swarm.emit({
        type: 'swarm.watch',
        agent: agent.id,
        watchId: prev.watchId,
        windowId: prev.windowId,
        state: 'cancelled',
        reason: 'replaced',
        ...(prev.context ? { context: prev.context } : {}),
      });
    }
    this.watches.set(agent.id, candidate);
    this.swarm.emit({
      type: 'swarm.watch',
      agent: agent.id,
      watchId: candidate.watchId,
      windowId,
      observe,
      state: 'armed',
      ...(context ? { context } : {}),
    });
    return {
      ok: true,
      summary: `watch armed (${candidate.watchId})`,
      output: `Window watch armed (${candidate.watchId}) on ${windowId}${context ? ` [${context}]` : ''}. End your turn now without extra polling; Swarm will wake only you when the condition matches.`,
    };
  }

  async _poll(w) {
    if (this._swarmStopped()) {
      this.cancel(w.workerId, 'swarm_ending');
      return;
    }
    if (this.watches.get(w.workerId) !== w || w.state !== 'watching' || w.inFlight) return;
    const agent = this.swarm.agent(w.workerId);
    if (!agent || (agent.state !== 'idle' && agent.state !== 'stalled')) return;

    const now = Date.now();
    if (now >= w.deadline) {
      this._expireWatch(w, agent);
      return;
    }

    w.inFlight = true;
    w.pendingNudge = false;
    w.lastPollAt = now;
    try {
      const obs = await this.mouse.observeForWatch({
        agentId: w.mouseAgentId,
        windowId: w.windowId,
        mode: w.observe,
        compact: w.compact,
        timeoutMs: Math.min(3000, Math.max(50, w.deadline - now)),
      });

      // Re-check Swarm liveness, watch identity, agent state, and deadline AFTER async IPC completes.
      if (this._swarmStopped()) {
        if (this.watches.get(w.workerId) === w) this.cancel(w.workerId, 'swarm_ending');
        return;
      }
      if (this.watches.get(w.workerId) !== w || w.state !== 'watching') return;
      const curAgent = this.swarm.agent(w.workerId);
      if (!curAgent || (curAgent.state !== 'idle' && curAgent.state !== 'stalled')) return;
      if (Date.now() >= w.deadline) {
        this._expireWatch(w, curAgent);
        return;
      }

      const { minPollMs, maxPollMs, pausedPollMs, nudgeDelayMs } = this._timing();

      if (obs.blocked) {
        if (['emergency_stop', 'human_paused', 'agent_paused'].includes(obs.blocked)) {
          // Never auto-resume or wake a paused/stopped agent. Slow heartbeat until externally resumed or timeout.
          w.blocked = obs.blocked;
          if (w.lastBlocked !== obs.blocked) {
            w.lastBlocked = obs.blocked;
            this.swarm.emit({
              type: 'swarm.watch',
              agent: w.workerId,
              watchId: w.watchId,
              windowId: w.windowId,
              state: 'blocked',
              reason: obs.blocked,
              ...(w.context ? { context: w.context } : {}),
            });
          }
          const left = w.deadline - Date.now();
          if (left <= 0) this._expireWatch(w, curAgent);
          else this._scheduleWatch(w, Math.min(pausedPollMs, left));
          return;
        }
        // Ownership or lock lost: stop watching without waking an extra turn.
        this.cancel(w.workerId, obs.blocked);
        curAgent.addNote('info', `Window watch ${w.watchId} on ${w.windowId} stopped (${obs.blocked}).`, { watchId: w.watchId, windowId: w.windowId });
        this.swarm.schedule();
        return;
      }

      if (w.blocked) {
        // Externally resumed: clear block flag and require a fresh verified observation (never act on stale state).
        w.blocked = null;
        w.lastBlocked = null;
        this.swarm.emit({
          type: 'swarm.watch',
          agent: w.workerId,
          watchId: w.watchId,
          windowId: w.windowId,
          state: 'watching',
          resumedObservation: true,
          ...(w.context ? { context: w.context } : {}),
        });
      }

      if (!obs.ok) {
        // Uncertain or observe_only (e.g. foreground focus change): never wake; back off cleanly.
        w.delayMs = Math.min(maxPollMs, Math.round(w.delayMs * 1.5));
        const left = w.deadline - Date.now();
        if (left <= 0) this._expireWatch(w, curAgent);
        else this._scheduleWatch(w, Math.min(w.delayMs, left));
        return;
      }

      // Detect silent reassignment (lock acquisition epoch or cursor changed while waiting) -> cancel without waking.
      if ((w.baselineLockAtMs != null && obs.acquiredAtMs != null && obs.acquiredAtMs !== w.baselineLockAtMs) ||
          (w.baselineCursorId && obs.cursorId && obs.cursorId !== w.baselineCursorId)) {
        this.cancel(w.workerId, 'reassigned');
        curAgent.addNote('info', `Window watch ${w.watchId} on ${w.windowId} stopped (reassigned).`, { watchId: w.watchId, windowId: w.windowId });
        this.swarm.schedule();
        return;
      }
      if (w.baselineLockAtMs == null && obs.acquiredAtMs != null) w.baselineLockAtMs = obs.acquiredAtMs;
      if (!w.baselineCursorId && obs.cursorId) w.baselineCursorId = obs.cursorId;

      const norm = w.observe === 'pixel'
        ? { digest: obs.pixelDigest }
        : normalizeUiTree(obs.tree);

      if (w.needsBaseline) {
        w.baselineFullDigest = norm.fullDigest || null;
        w.baselineCompactDigest = norm.compactDigest || null;
        w.baselineDigest = norm.digest;
        w.needsBaseline = false;
        w.delayMs = minPollMs;
        const left = w.deadline - Date.now();
        if (left <= 0) this._expireWatch(w, curAgent);
        else this._scheduleWatch(w, Math.min(w.delayMs, left));
        return;
      }

      const hit = evaluateWatch(w, norm);
      if (hit.matched) {
        // Final deadline & liveness guard before atomic disarm and wake.
        if (this._swarmStopped() || this.watches.get(w.workerId) !== w || w.state !== 'watching') return;
        if (Date.now() >= w.deadline) {
          this._expireWatch(w, curAgent);
          return;
        }
        this._clearTimer(w);
        w.state = 'triggered';
        this.watches.delete(w.workerId);
        const refParts = [
          `watch_id=${w.watchId}`,
          `run_id=${this.swarm.id}`,
          `window_id=${w.windowId}`,
          ...(w.context ? [`context=${w.context}`] : []),
          ...(obs.treeId ? [`tree_id=${obs.treeId}`] : []),
          ...(obs.snapshotId ? [`snapshot_id=${obs.snapshotId}`] : []),
          ...(hit.matchedElementId ? [`element_id=${hit.matchedElementId}`] : []),
          `observed_at=${obs.capturedAtMs}`,
        ];
        const noteText = `Your assigned window matched (${hit.summary}; ${refParts.join(', ')}). Verify the current window state before acting; never repeat a prior input or use stale observation IDs.`;
        this.swarm.emit({
          type: 'swarm.watch',
          agent: w.workerId,
          watchId: w.watchId,
          windowId: w.windowId,
          state: 'matched',
          ...(w.context ? { context: w.context } : {}),
        });
        curAgent.addNote('ready', noteText, {
          watchId: w.watchId,
          windowId: w.windowId,
          ...(w.context ? { context: w.context } : {}),
        });
        this.swarm.schedule();
        return;
      }

      w.delayMs = w.pendingNudge ? nudgeDelayMs : Math.min(maxPollMs, Math.round(w.delayMs * 1.5));
      const left = w.deadline - Date.now();
      if (left <= 0) this._expireWatch(w, curAgent);
      else this._scheduleWatch(w, Math.min(w.delayMs, left));
    } finally {
      w.inFlight = false;
    }
  }

  _expireWatch(w, agent) {
    if (this.watches.get(w.workerId) !== w) return;
    this._clearTimer(w);
    w.state = 'timeout';
    this.watches.delete(w.workerId);
    this.swarm.emit({
      type: 'swarm.watch',
      agent: w.workerId,
      watchId: w.watchId,
      windowId: w.windowId,
      state: 'timeout',
      ...(w.blocked ? { reason: w.blocked } : {}),
      ...(w.context ? { context: w.context } : {}),
    });
    // Non-waking info note so abandoned watches never burn extra AI turns.
    if (agent) {
      agent.addNote('info', `Window watch ${w.watchId} on ${w.windowId} timed out without matching${w.blocked ? ` (blocked: ${w.blocked})` : ''}.`, {
        watchId: w.watchId,
        windowId: w.windowId,
      });
    }
    this.swarm.schedule();
  }
}
