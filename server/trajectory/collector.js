// Agent Trace Recorder — Async Non-Blocking Collector with Provider Policy Enforcement.
// - OFF by default; immediately stops new collection when toggled OFF.
// - Evaluates server/trajectory/policy.js in startCapture():
//     * Only captures standard interface outputs.
//     * Refuses to start capture when collection_allowed === false (counts policySkipped).
//     * Automatically suppresses thinking (or restricted fields) when thinking_collection_allowed === false,
//       even if the user enabled thinking capture in UI settings.
//     * Preserves upstream/participant model metadata for mixed-model contamination tracking.
// - Completely isolated: all errors are swallowed and counted internally so collector/masker/policy
//   failures NEVER affect or slow normal agent execution, GM, Worker, or Lean 4 task kernel.

import { TrajectoryMasker } from './masker.js';
import {
  SCHEMA_VERSION,
  makeTrajectoryId,
  normalizeTrajectory,
  resolveAgentIdentity,
  projectKeyOf,
} from './normalizer.js';
import { evaluateProviderPolicy } from './policy.js';

export const MAX_EVENTS_PER_TURN = 10000;
export const MAX_ACTIVE_CAPTURES = 128;
export const STALE_CAPTURE_MS = 6 * 60 * 60 * 1000;

export class TrajectoryCollector {
  constructor({
    storage,
    dataDirs = [],
    getSecrets = null,
    getPersonNames = null,
    onBeforeMask = null,
    maxEventsPerTurn = MAX_EVENTS_PER_TURN,
    maxActiveCaptures = MAX_ACTIVE_CAPTURES,
    staleCaptureMs = STALE_CAPTURE_MS,
  } = {}) {
    this.storage = storage;
    this.dataDirs = Array.isArray(dataDirs) ? dataDirs : [];
    this.getSecrets = typeof getSecrets === 'function' ? getSecrets : () => [];
    this.getPersonNames = typeof getPersonNames === 'function' ? getPersonNames : () => [];
    this._onBeforeMask = typeof onBeforeMask === 'function' ? onBeforeMask : null; // test hook only
    this.maxEventsPerTurn = Math.max(1, Math.floor(Number(maxEventsPerTurn) || MAX_EVENTS_PER_TURN));
    this.maxActiveCaptures = Math.max(1, Math.floor(Number(maxActiveCaptures) || MAX_ACTIVE_CAPTURES));
    this.staleCaptureMs = Math.max(1000, Math.floor(Number(staleCaptureMs) || STALE_CAPTURE_MS));
    this._active = new Map(); // captureId -> ActiveCapture
    this._pendingOps = new Set(); // track background async writes for clean flush() in tests
  }

  _pruneStaleCaptures(now = Date.now()) {
    if (!this._active.size) return;
    for (const [id, cap] of this._active) {
      const lastAt = typeof cap.lastEventAt === 'number' ? cap.lastEventAt : cap.startedAt;
      if (now - lastAt > this.staleCaptureMs) {
        cap.finished = true;
        this._active.delete(id);
      }
    }
    // Enforce hard cap on active captures (evict oldest idle entries first) to prevent unbounded memory growth
    while (this._active.size >= this.maxActiveCaptures) {
      let oldestId = null;
      let oldestAt = Infinity;
      for (const [id, cap] of this._active) {
        const lastAt = typeof cap.lastEventAt === 'number' ? cap.lastEventAt : cap.startedAt;
        if (lastAt < oldestAt) {
          oldestAt = lastAt;
          oldestId = id;
        }
      }
      if (!oldestId) break;
      const evicted = this._active.get(oldestId);
      if (evicted) evicted.finished = true;
      this._active.delete(oldestId);
    }
  }

  _track(promise) {
    const p = Promise.resolve(promise).catch(() => {
      try {
        this.storage.incrementCollectorErrors();
      } catch {
        /* never throw */
      }
    });
    this._pendingOps.add(p);
    p.finally(() => this._pendingOps.delete(p));
    return p;
  }

  async flush() {
    while (this._pendingOps.size > 0) {
      await Promise.all([...this._pendingOps]);
    }
  }

  _safeKnownSecrets() {
    try {
      const list = this.getSecrets();
      return Array.isArray(list) ? list.filter((s) => typeof s === 'string' && s.length >= 6) : [];
    } catch {
      return [];
    }
  }

  _safePersonNames() {
    try {
      const list = this.getPersonNames();
      return Array.isArray(list) ? list.filter((s) => typeof s === 'string' && s.trim().length >= 3) : [];
    } catch {
      return [];
    }
  }

  // Start capturing a single isolated turn/worker trace.
  // Returns captureId string or null when disabled / excluded / policy-disallowed / error.
  startCapture(meta = {}) {
    try {
      if (!this.storage || !this.storage.isActiveFor(meta.workspace)) return null;

      const cfg = this.storage.config;
      const identity = resolveAgentIdentity({
        model: meta.model,
        sourceAgent: meta.source_agent || meta.sourceAgent,
        sourceModel: meta.source_model || meta.sourceModel,
      });

      // Apply Provider Policy (including DATA_DIR/trace-policy-overrides.json)
      const policy = evaluateProviderPolicy({
        model: meta.model,
        source_agent: identity.source_agent,
        source_model: identity.source_model,
        provider: identity.api_provider,
        execution_harness: identity.execution_harness,
        api_provider: identity.api_provider,
        workspace: meta.workspace || '',
        dataDir: this.storage.dataDir,
        overrides: meta.overrides || null,
      });

      // Hard collection gate: never collect if policy disallows collection
      if (!policy.collection_allowed) {
        this.storage.incrementPolicySkipped('collection_restricted');
        return null;
      }

      // Enforce policy-permitted capture targets (overrides user settings downward only)
      const effectiveTargets = { ...cfg.targets };
      if (!policy.thinking_collection_allowed) {
        effectiveTargets.thinking = false;
      }

      const trajectoryId = meta.trajectory_id || makeTrajectoryId();
      const startedAt = typeof meta.startedAt === 'number' ? meta.startedAt : Date.now();

      // Fresh ephemeral masker per trajectory: distinct random paths across traces,
      // deterministic within this trace, never persisted to disk.
      const masker = new TrajectoryMasker({
        mode: cfg.pathMaskMode,
        workspace: meta.workspace || '',
        worktree: meta.worktree || '',
        scratch: meta.scratch || '',
        homeDir: meta.homeDir,
        tempDir: meta.tempDir,
        username: meta.username,
        hostname: meta.hostname,
        extraRoots: meta.extraRoots || [],
        dataDirs: this.dataDirs,
        knownSecrets: [...this._safeKnownSecrets(), ...(Array.isArray(meta.knownSecrets) ? meta.knownSecrets : [])],
        personNames: [...this._safePersonNames(), ...(Array.isArray(meta.personNames) ? meta.personNames : [])],
      });

      const participants = Array.isArray(meta.participants) ? meta.participants.slice() : [];

      const capture = {
        trajectoryId,
        startedAt,
        lastEventAt: startedAt,
        meta: {
          sessionId: meta.sessionId || meta.session_id || '',
          taskId: meta.taskId || meta.task_id || meta.turnId || trajectoryId,
          parentTaskId: meta.parentTaskId ?? meta.parent_task_id ?? null,
          turnId: meta.turnId || null,
          agentRole: meta.agent_role || meta.agentRole || 'solo',
          model: meta.model || null,
          sourceAgent: identity.source_agent,
          sourceModel: identity.source_model,
          provider: identity.api_provider,
          workspace: meta.workspace || '',
          worktree: meta.worktree || null,
          gitBranch: meta.gitBranch || null,
          permission: meta.permission || 'ask',
          systemPrompt: meta.systemPrompt || '',
          inputMessages: Array.isArray(meta.inputMessages) ? meta.inputMessages.slice() : [],
          tools: Array.isArray(meta.tools) ? meta.tools.slice() : [],
          taskDependencies: Array.isArray(meta.taskDependencies) ? meta.taskDependencies.slice() : [],
          participants,
          targets: effectiveTargets,
          policy,
          overrides: meta.overrides || null,
        },
        events: [],
        eventsTruncated: false,
        droppedEventsCount: 0,
        masker,
        dropped: false,
        finished: false,
        checkpointSeq: 0,
        chain: Promise.resolve(),
      };

      this._pruneStaleCaptures(startedAt);
      this._active.set(trajectoryId, capture);

      // Write crash-safe masked "start" record asynchronously
      const startHeader = {
        record_type: 'start',
        schema_version: SCHEMA_VERSION,
        trajectory_id: trajectoryId,
        started_at: new Date(startedAt).toISOString(),
        session_id: capture.meta.sessionId,
        task_id: capture.meta.taskId,
        parent_task_id: capture.meta.parentTaskId,
        turn_id: capture.meta.turnId,
        agent_role: capture.meta.agentRole,
        source_agent: capture.meta.sourceAgent,
        source_model: capture.meta.sourceModel,
        provider: capture.meta.provider,
        project_id: projectKeyOf(capture.meta.workspace),
        environment: {
          os: process.platform,
          arch: process.arch,
          workspace: capture.meta.workspace,
          worktree: capture.meta.worktree,
          git_branch: capture.meta.gitBranch,
          permission_mode: capture.meta.permission,
        },
        task_dependencies: capture.meta.taskDependencies,
        policy: capture.meta.policy,
        participants: capture.meta.participants,
      };

      this._enqueue(capture, async () => {
        if (!this.storage.config.enabled || capture.dropped) return;
        if (this._onBeforeMask) this._onBeforeMask('start', capture);
        const res = capture.masker.maskTrajectory(startHeader);
        if (!res.ok) {
          capture.dropped = true;
          this.storage.incrementMaskedDropped(res.reason);
          await this.storage.discard(trajectoryId);
          return;
        }
        await this.storage.appendRecord(trajectoryId, res.masked);
      });

      return trajectoryId;
    } catch {
      try {
        this.storage && this.storage.incrementCollectorErrors();
      } catch {
        /* ignore */
      }
      return null;
    }
  }

  _enqueue(capture, fn) {
    capture.chain = capture.chain
      .then(fn)
      .catch(() => {
        try {
          this.storage.incrementCollectorErrors();
        } catch {
          /* ignore */
        }
      });
    this._track(capture.chain);
  }

  // Record a live turn event (non-blocking, never mutates ev)
  recordEvent(captureId, ev) {
    try {
      if (!captureId || !ev || typeof ev !== 'object') return;
      if (!this.storage || !this.storage.config.enabled) return;
      const capture = this._active.get(captureId);
      if (!capture || capture.finished || capture.dropped) return;
      // Suppress thinking events immediately when policy disallows thinking collection
      if (!capture.meta.targets.thinking && (ev.type === 'thinking.start' || ev.type === 'thinking.delta' || ev.type === 'thinking.end')) {
        return;
      }
      const now = Date.now();
      capture.lastEventAt = now;
      if (capture.events.length >= this.maxEventsPerTurn) {
        if (!capture.eventsTruncated) {
          capture.eventsTruncated = true;
          capture.events.push({ t: now, type: 'trace.truncated', truncated: true, max_events: this.maxEventsPerTurn });
        }
        capture.droppedEventsCount++;
        return;
      }
      capture.events.push({ t: typeof ev.t === 'number' ? ev.t : now, ...ev });
    } catch {
      try {
        this.storage && this.storage.incrementCollectorErrors();
      } catch {
        /* ignore */
      }
    }
  }

  // Replace the tool definitions of a running capture (a harness turn knows its MCP tools only after its kit is built)
  setTools(captureId, tools) {
    try {
      if (!captureId || !Array.isArray(tools)) return;
      const capture = this._active.get(captureId);
      if (!capture || capture.finished || capture.dropped) return;
      capture.meta.tools = tools.slice();
    } catch {
      /* ignore */
    }
  }

  // Optional incremental checkpoint for long-running tasks (masked & leak-checked before write)
  recordCheckpointMessage(captureId, message) {
    try {
      if (!captureId || !message || typeof message !== 'object') return;
      if (!this.storage || !this.storage.config.enabled) return;
      const capture = this._active.get(captureId);
      if (!capture || capture.finished || capture.dropped) return;
      const seq = capture.checkpointSeq++;
      const sanitizedMsg = { ...message };
      if (!capture.meta.targets.thinking && sanitizedMsg.role === 'assistant') {
        sanitizedMsg.reasoning_content = null;
        sanitizedMsg.reasoning_type = 'unavailable';
      }
      const payload = { record_type: 'message', seq, message: sanitizedMsg };
      this._enqueue(capture, async () => {
        if (!this.storage.config.enabled || capture.dropped) return;
        const res = capture.masker.maskTrajectory(payload);
        if (!res.ok) {
          capture.dropped = true;
          this.storage.incrementMaskedDropped(res.reason);
          await this.storage.discard(capture.trajectoryId);
          return;
        }
        await this.storage.appendRecord(capture.trajectoryId, res.masked);
      });
    } catch {
      try {
        this.storage && this.storage.incrementCollectorErrors();
      } catch {
        /* ignore */
      }
    }
  }

  // Finish capture asynchronously: normalize, mask, leak-check (fail-closed), persist complete record
  finishCapture(captureId, endMeta = {}) {
    try {
      if (!captureId) return;
      const capture = this._active.get(captureId);
      if (!capture || capture.finished) return;
      capture.finished = true;
      this._active.delete(captureId);

      if (!this.storage || !this.storage.config.enabled || capture.dropped) {
        if (this.storage && capture.dropped) {
          this._enqueue(capture, () => this.storage.discard(capture.trajectoryId));
        }
        return;
      }

      const endedAt = typeof endMeta.endedAt === 'number' ? endMeta.endedAt : Date.now();

      this._enqueue(capture, async () => {
        if (!this.storage.config.enabled || capture.dropped) return;
        if (this._onBeforeMask) this._onBeforeMask('complete', capture);

        const normalized = normalizeTrajectory({
          trajectory_id: capture.trajectoryId,
          sessionId: capture.meta.sessionId,
          taskId: capture.meta.taskId,
          parentTaskId: capture.meta.parentTaskId,
          turnId: capture.meta.turnId,
          agent_role: capture.meta.agentRole,
          model: capture.meta.model,
          source_agent: capture.meta.sourceAgent,
          source_model: capture.meta.sourceModel,
          workspace: capture.meta.workspace,
          worktree: capture.meta.worktree,
          gitBranch: endMeta.gitBranch || capture.meta.gitBranch,
          permission: capture.meta.permission,
          systemPrompt: capture.meta.systemPrompt,
          inputMessages: capture.meta.inputMessages,
          tools: capture.meta.tools,
          taskDependencies: capture.meta.taskDependencies,
          participants: capture.meta.participants,
          interAgentMessages: endMeta.interAgentMessages || [],
          events: capture.events,
          dataDirs: this.dataDirs,
          dataDir: this.storage.dataDir,
          overrides: capture.meta.overrides,
          policy: capture.meta.policy,
          targets: capture.meta.targets,
          startedAt: capture.startedAt,
          endedAt,
          completionState: endMeta.completionState || 'complete',
          aborted: !!endMeta.aborted,
          timedOut: !!endMeta.timedOut,
          cancelled: !!endMeta.cancelled,
          error: endMeta.error || null,
          agentReported: endMeta.agentReported || null,
        });

        const res = capture.masker.maskTrajectory(normalized);
        if (!res.ok) {
          capture.dropped = true;
          this.storage.incrementMaskedDropped(res.reason);
          await this.storage.discard(capture.trajectoryId);
          return;
        }

        await this.storage.appendRecord(capture.trajectoryId, {
          record_type: 'complete',
          trajectory: res.masked,
        });
        this.storage.enforceLimits();
      });
    } catch {
      try {
        this.storage && this.storage.incrementCollectorErrors();
      } catch {
        /* ignore */
      }
    }
  }

  captureCompletedTurn(rawTurn = {}) {
    const id = this.startCapture(rawTurn);
    if (!id) return null;
    for (const ev of Array.isArray(rawTurn.events) ? rawTurn.events : []) {
      this.recordEvent(id, ev);
    }
    this.finishCapture(id, {
      endedAt: rawTurn.endedAt,
      aborted: rawTurn.aborted,
      timedOut: rawTurn.timedOut,
      cancelled: rawTurn.cancelled,
      error: rawTurn.error,
      agentReported: rawTurn.agentReported,
      completionState: rawTurn.completionState,
    });
    return id;
  }
}
