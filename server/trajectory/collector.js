// Masked Trajectory Logging — Async Non-Blocking Collector (Sections 2, 3, 4, 13).
// - OFF by default; immediately stops new collection when toggled OFF.
// - Per-project exclusion respected before any capture starts.
// - Completely isolated: all errors are swallowed and counted in internal metrics so
//   collector/masker issues NEVER slow, alter, or disrupt normal agent execution, GM,
//   Worker, or Lean 4 task kernel.
// - Each parallel turn/worker gets an independent ActiveCapture + ephemeral TrajectoryMasker,
//   guaranteeing parallel agent trajectories never interleave or share mutable state.

import { TrajectoryMasker } from './masker.js';
import {
  SCHEMA_VERSION,
  makeTrajectoryId,
  normalizeTrajectory,
  resolveAgentIdentity,
  resolveLicenseEligibility,
  projectKeyOf,
} from './normalizer.js';

export class TrajectoryCollector {
  constructor({ storage, dataDirs = [], getSecrets = null, getPersonNames = null, onBeforeMask = null } = {}) {
    this.storage = storage;
    this.dataDirs = Array.isArray(dataDirs) ? dataDirs : [];
    this.getSecrets = typeof getSecrets === 'function' ? getSecrets : () => [];
    this.getPersonNames = typeof getPersonNames === 'function' ? getPersonNames : () => [];
    this._onBeforeMask = typeof onBeforeMask === 'function' ? onBeforeMask : null; // test hook only
    this._active = new Map(); // captureId -> ActiveCapture
    this._pendingOps = new Set(); // track background async writes for clean flush() in tests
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

  // Wait for all queued background writes to settle (used in tests and graceful shutdown)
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

  // Start capturing a single isolated turn/worker trajectory.
  // Returns captureId string or null when disabled / excluded / error.
  startCapture(meta = {}) {
    try {
      if (!this.storage || !this.storage.isActiveFor(meta.workspace)) return null;

      const cfg = this.storage.config;
      const trajectoryId = meta.trajectory_id || makeTrajectoryId();
      const startedAt = typeof meta.startedAt === 'number' ? meta.startedAt : Date.now();
      const identity = resolveAgentIdentity({
        model: meta.model,
        sourceAgent: meta.source_agent || meta.sourceAgent,
        sourceModel: meta.source_model || meta.sourceModel,
      });

      // Fresh ephemeral masker per trajectory: distinct random paths across trajectories,
      // deterministic within this trajectory, never written to disk.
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

      const capture = {
        trajectoryId,
        startedAt,
        meta: {
          sessionId: meta.sessionId || meta.session_id || '',
          taskId: meta.taskId || meta.task_id || meta.turnId || trajectoryId,
          parentTaskId: meta.parentTaskId ?? meta.parent_task_id ?? null,
          turnId: meta.turnId || null,
          agentRole: meta.agent_role || meta.agentRole || 'solo',
          model: meta.model || null,
          sourceAgent: identity.source_agent,
          sourceModel: identity.source_model,
          provider: identity.provider,
          workspace: meta.workspace || '',
          worktree: meta.worktree || null,
          gitBranch: meta.gitBranch || null,
          permission: meta.permission || 'ask',
          systemPrompt: meta.systemPrompt || '',
          inputMessages: Array.isArray(meta.inputMessages) ? meta.inputMessages.slice() : [],
          tools: Array.isArray(meta.tools) ? meta.tools.slice() : [],
          taskDependencies: Array.isArray(meta.taskDependencies) ? meta.taskDependencies.slice() : [],
          targets: { ...cfg.targets },
          licenseEligibility: resolveLicenseEligibility({ provider: identity.provider, workspace: meta.workspace || '' }),
        },
        events: [],
        masker,
        dropped: false,
        finished: false,
        checkpointSeq: 0,
        // Serialized async write chain per capture (non-blocking to caller)
        chain: Promise.resolve(),
      };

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
        license_eligibility: capture.meta.licenseEligibility,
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
      // Shallow clone to avoid mutating caller's event object
      capture.events.push({ t: typeof ev.t === 'number' ? ev.t : Date.now(), ...ev });
    } catch {
      try {
        this.storage && this.storage.incrementCollectorErrors();
      } catch {
        /* ignore */
      }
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
      const payload = { record_type: 'message', seq, message };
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

      // If turned OFF mid-turn, immediately stop writing new data and discard partial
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
          interAgentMessages: endMeta.interAgentMessages || [],
          events: capture.events,
          dataDirs: this.dataDirs,
          targets: capture.meta.targets,
          startedAt: capture.startedAt,
          endedAt,
          completionState: endMeta.completionState || 'complete',
          aborted: !!endMeta.aborted,
          timedOut: !!endMeta.timedOut,
          cancelled: !!endMeta.cancelled,
          error: endMeta.error || null,
          agentReported: endMeta.agentReported || null,
          licenseEligibility: capture.meta.licenseEligibility,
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

  // Convenience helper for one-shot completed turns (tests or batch capture)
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
