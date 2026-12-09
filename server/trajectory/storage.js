// Masked Trajectory Logging — Crash-Safe Local Storage & Config (Sections 2, 8, 10).
// - Strictly local-only; NEVER transmits data externally.
// - OFF by default: creates zero files/folders while disabled.
// - Per-trajectory append-only JSONL under <storageDir>/records/<trajectory_id>.jsonl:
//     line 1: { record_type: "start", ...masked header... }
//     line 2..N: { record_type: "message", seq, message: ...masked message... }
//     final line: { record_type: "complete", trajectory: ...full masked trajectory... }
// - Abnormal exits / crashes leave a valid JSONL without a "complete" line; reader
//   reconstructs prior valid entries cleanly and marks completion_state = "incomplete".
// - Enforces configurable storage size cap (MB) and retention period (days).

import fs from 'node:fs';
import path from 'node:path';
import { PATH_MASK_MODES } from './masker.js';
import { SCHEMA_VERSION, computeOutcome, computeTokenEstimates } from './normalizer.js';

export const DEFAULT_TARGETS = {
  systemPrompt: true,
  userPrompt: true,
  thinking: true,
  assistantMessage: true,
  toolDefinitions: true,
  toolCalls: true,
  toolResults: true,
  gitDiff: true,
  testResults: true,
  errorRecovery: true,
  gmDecisions: true,
  interAgent: true,
};

export const DEFAULT_CONFIG = {
  enabled: false,
  excludedProjects: [],
  projectModes: {},
  targets: { ...DEFAULT_TARGETS },
  pathMaskMode: 'randomized',
  storageDir: '',
  maxSizeMb: 500,
  retentionDays: 90,
};

function normalizeProjectPath(p) {
  if (!p || typeof p !== 'string') return '';
  try {
    const resolved = path.resolve(p.trim());
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  } catch {
    return p.trim();
  }
}

function clampInt(val, min, max, fallback) {
  const n = Math.floor(Number(val));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function sanitizeConfig(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const targets = { ...DEFAULT_TARGETS };
  if (src.targets && typeof src.targets === 'object') {
    for (const k of Object.keys(DEFAULT_TARGETS)) {
      if (k in src.targets) targets[k] = !!src.targets[k];
    }
  }
  const projectModes = {};
  if (src.projectModes && typeof src.projectModes === 'object') {
    for (const [k, v] of Object.entries(src.projectModes)) {
      const key = normalizeProjectPath(k);
      if (key && (v === 'include' || v === 'exclude')) projectModes[key] = v;
    }
  }
  const excludedSet = new Set(
    (Array.isArray(src.excludedProjects) ? src.excludedProjects : [])
      .map(normalizeProjectPath)
      .filter(Boolean),
  );
  for (const [k, v] of Object.entries(projectModes)) {
    if (v === 'exclude') excludedSet.add(k);
    else excludedSet.delete(k);
  }
  for (const k of excludedSet) projectModes[k] = 'exclude';

  let storageDir = '';
  if (typeof src.storageDir === 'string' && src.storageDir.trim()) {
    const trimmed = src.storageDir.trim();
    // Strictly local path only: refuse URLs
    if (!/^[a-z]+:\/\//i.test(trimmed)) storageDir = path.resolve(trimmed);
  }

  return {
    enabled: !!src.enabled,
    excludedProjects: [...excludedSet],
    projectModes,
    targets,
    pathMaskMode: PATH_MASK_MODES.includes(src.pathMaskMode) ? src.pathMaskMode : 'randomized',
    storageDir,
    maxSizeMb: clampInt(src.maxSizeMb, 10, 50000, DEFAULT_CONFIG.maxSizeMb),
    retentionDays: clampInt(src.retentionDays, 0, 3650, DEFAULT_CONFIG.retentionDays),
  };
}

// Safe trajectory id check to prevent path traversal
const SAFE_ID_RE = /^[A-Za-z0-9_-]{4,80}$/;

function parseJsonlFile(filePath) {
  let text;
  try {
    text = fs.readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
  const lines = text.split(/\r?\n/);
  let startRec = null;
  let completeRec = null;
  const messages = [];
  let corruptLines = 0;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let obj;
    try {
      obj = JSON.parse(trimmed);
    } catch {
      // Truncated trailing line from a crash: skip without corrupting prior valid events
      corruptLines++;
      continue;
    }
    if (!obj || typeof obj !== 'object') continue;
    if (obj.record_type === 'complete' && obj.trajectory && typeof obj.trajectory === 'object') {
      completeRec = obj.trajectory;
    } else if (obj.record_type === 'start') {
      startRec = obj;
    } else if (obj.record_type === 'message' && obj.message && typeof obj.message === 'object') {
      messages.push(obj.message);
    } else if (obj.schema_version && obj.trajectory_id && Array.isArray(obj.messages)) {
      // Standalone trajectory JSON line
      completeRec = obj;
    }
  }

  if (completeRec) {
    return completeRec;
  }

  if (!startRec) return null;

  // Reconstruct an incomplete trajectory (crashed or abnormally terminated mid-turn)
  const token_estimates = computeTokenEstimates(messages);
  const thinkingTypes = [...new Set(
    messages.filter((m) => m.role === 'assistant').map((m) => m.reasoning_type || 'unavailable'),
  )];
  const has_thinking = messages.some(
    (m) => m.role === 'assistant' && typeof m.reasoning_content === 'string' && m.reasoning_content.length > 0,
  );
  const outcome = computeOutcome({ completionState: 'incomplete' });

  return {
    schema_version: startRec.schema_version || SCHEMA_VERSION,
    trajectory_id: startRec.trajectory_id,
    session_id: startRec.session_id || '',
    task_id: startRec.task_id || startRec.trajectory_id,
    parent_task_id: startRec.parent_task_id ?? null,
    agent_role: startRec.agent_role || 'solo',
    source_agent: startRec.source_agent || 'unknown',
    source_model: startRec.source_model || 'unknown',
    environment: startRec.environment || {},
    tools: Array.isArray(startRec.tools) ? startRec.tools : [],
    messages,
    outcome,
    artifacts: {
      git_diff: [],
      task_dependencies: Array.isArray(startRec.task_dependencies) ? startRec.task_dependencies : [],
      inter_agent_messages: [],
      gm_decisions: [],
    },
    metadata: {
      created_at: startRec.started_at || new Date().toISOString(),
      started_at: startRec.started_at || new Date().toISOString(),
      ended_at: null,
      duration_ms: 0,
      turn_id: startRec.turn_id || null,
      project_id: startRec.project_id || 'proj_unknown',
      provider: startRec.provider || startRec.source_agent || 'unknown',
      license_eligibility: startRec.license_eligibility || {
        provider: startRec.provider || 'unknown',
        code_license: 'unknown',
        training_allowed: 'unknown',
        redistribution_allowed: 'unknown',
        notes: 'Incomplete trajectory recovered after abnormal exit.',
      },
      token_estimates,
      thinking_summary: {
        has_thinking,
        types: thinkingTypes.length ? thinkingTypes : ['unavailable'],
      },
      recovered_corrupt_lines: corruptLines,
    },
  };
}

function summaryOf(traj, sizeBytes = 0) {
  const te = (traj.metadata && traj.metadata.token_estimates) || {};
  const ts = (traj.metadata && traj.metadata.thinking_summary) || {};
  const out = traj.outcome || {};
  return {
    trajectory_id: traj.trajectory_id,
    session_id: traj.session_id || '',
    task_id: traj.task_id || '',
    parent_task_id: traj.parent_task_id ?? null,
    agent_role: traj.agent_role || 'solo',
    source_agent: traj.source_agent || 'unknown',
    source_model: traj.source_model || 'unknown',
    outcome: out.status || 'unverified',
    completion_state: out.completion_state || 'complete',
    verified: !!out.verified,
    has_thinking: !!ts.has_thinking,
    thinking_types: Array.isArray(ts.types) ? ts.types : ['unavailable'],
    assistant_turns: Number(te.assistant_turns) || 0,
    tool_calls: Number(te.tool_calls) || 0,
    trainable_tokens: Number(te.trainable) || 0,
    total_tokens: Number(te.total) || 0,
    languages: (traj.environment && Array.isArray(traj.environment.languages)) ? traj.environment.languages : [],
    created_at: (traj.metadata && traj.metadata.created_at) || '',
    duration_ms: (traj.metadata && Number(traj.metadata.duration_ms)) || 0,
    bytes: sizeBytes,
  };
}

export class TrajectoryStorage {
  constructor({ dataDir }) {
    this.dataDir = path.resolve(dataDir);
    this.configFile = path.join(this.dataDir, 'trajectory-config.json');
    this.defaultStorageDir = path.join(this.dataDir, 'trajectories');
    this.config = this._loadConfig();
    this._metrics = this._loadMetrics();
  }

  get storageDir() {
    return this.config.storageDir || this.defaultStorageDir;
  }

  get recordsDir() {
    return path.join(this.storageDir, 'records');
  }

  get metricsFile() {
    return path.join(this.storageDir, 'metrics.json');
  }

  _loadConfig() {
    try {
      if (!fs.existsSync(this.configFile)) return sanitizeConfig(DEFAULT_CONFIG);
      const parsed = JSON.parse(fs.readFileSync(this.configFile, 'utf8'));
      return sanitizeConfig(parsed);
    } catch {
      return sanitizeConfig(DEFAULT_CONFIG);
    }
  }

  _loadMetrics() {
    try {
      if (!fs.existsSync(this.metricsFile)) return { maskedDropped: 0, collectorErrors: 0, dropReasons: {} };
      const parsed = JSON.parse(fs.readFileSync(this.metricsFile, 'utf8'));
      return {
        maskedDropped: Number(parsed.maskedDropped) || 0,
        collectorErrors: Number(parsed.collectorErrors) || 0,
        dropReasons: parsed.dropReasons && typeof parsed.dropReasons === 'object' ? parsed.dropReasons : {},
      };
    } catch {
      return { maskedDropped: 0, collectorErrors: 0, dropReasons: {} };
    }
  }

  _saveMetrics() {
    try {
      fs.mkdirSync(this.storageDir, { recursive: true });
      const tmp = `${this.metricsFile}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this._metrics, null, 2), 'utf8');
      fs.renameSync(tmp, this.metricsFile);
    } catch {
      /* never disrupt caller on metrics write error */
    }
  }

  getConfig() {
    return {
      ...this.config,
      targets: { ...this.config.targets },
      excludedProjects: [...this.config.excludedProjects],
      projectModes: { ...this.config.projectModes },
      effectiveStorageDir: this.storageDir,
      defaultStorageDir: this.defaultStorageDir,
    };
  }

  updateConfig(patch = {}) {
    const merged = {
      ...this.config,
      ...patch,
      targets: patch.targets ? { ...this.config.targets, ...patch.targets } : this.config.targets,
      projectModes: patch.projectModes ? { ...this.config.projectModes, ...patch.projectModes } : this.config.projectModes,
    };
    if (Array.isArray(patch.excludedProjects)) {
      merged.excludedProjects = patch.excludedProjects;
      // Rebuild projectModes from explicit list if projectModes wasn't also passed
      if (!patch.projectModes) {
        const nextModes = {};
        for (const p of patch.excludedProjects) {
          const norm = normalizeProjectPath(p);
          if (norm) nextModes[norm] = 'exclude';
        }
        merged.projectModes = nextModes;
      }
    }
    this.config = sanitizeConfig(merged);
    fs.mkdirSync(this.dataDir, { recursive: true });
    const tmp = `${this.configFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.config, null, 2), 'utf8');
    fs.renameSync(tmp, this.configFile);
    this._metrics = this._loadMetrics();
    if (fs.existsSync(this.recordsDir)) {
      this.enforceLimits();
    }
    return this.getConfig();
  }

  isProjectExcluded(workspace) {
    if (!workspace) return false;
    const norm = normalizeProjectPath(workspace);
    if (!norm) return false;
    if (this.config.projectModes[norm] === 'exclude') return true;
    return this.config.excludedProjects.includes(norm);
  }

  isActiveFor(workspace) {
    if (!this.config.enabled) return false;
    if (workspace && this.isProjectExcluded(workspace)) return false;
    return true;
  }

  recordPath(trajectoryId) {
    if (!SAFE_ID_RE.test(String(trajectoryId || ''))) {
      throw new Error('Invalid trajectory id');
    }
    return path.join(this.recordsDir, `${trajectoryId}.jsonl`);
  }

  // Append one pre-masked JSONL record (crash-safe)
  async appendRecord(trajectoryId, recordObj) {
    const file = this.recordPath(trajectoryId);
    await fs.promises.mkdir(this.recordsDir, { recursive: true });
    const line = `${JSON.stringify(recordObj)}\n`;
    await fs.promises.appendFile(file, line, 'utf8');
  }

  // Delete partial file when fail-closed drop triggers
  async discard(trajectoryId) {
    try {
      const file = this.recordPath(trajectoryId);
      await fs.promises.rm(file, { force: true });
    } catch {
      /* ignore missing file */
    }
  }

  incrementMaskedDropped(reason = 'unknown') {
    this._metrics.maskedDropped++;
    const key = String(reason || 'unknown').split(':')[0].slice(0, 40);
    this._metrics.dropReasons[key] = (this._metrics.dropReasons[key] || 0) + 1;
    if (this.config.enabled || fs.existsSync(this.storageDir)) {
      this._saveMetrics();
    }
  }

  incrementCollectorErrors() {
    this._metrics.collectorErrors++;
    if (this.config.enabled || fs.existsSync(this.storageDir)) {
      this._saveMetrics();
    }
  }

  _listFiles() {
    if (!fs.existsSync(this.recordsDir)) return [];
    const entries = [];
    for (const name of fs.readdirSync(this.recordsDir)) {
      if (!name.endsWith('.jsonl')) continue;
      const full = path.join(this.recordsDir, name);
      try {
        const st = fs.statSync(full);
        if (!st.isFile()) continue;
        entries.push({ id: name.slice(0, -6), file: full, size: st.size, mtimeMs: st.mtimeMs });
      } catch {
        /* file disappeared concurrently */
      }
    }
    entries.sort((a, b) => b.mtimeMs - a.mtimeMs);
    return entries;
  }

  get(trajectoryId) {
    try {
      const file = this.recordPath(trajectoryId);
      if (!fs.existsSync(file)) return null;
      return parseJsonlFile(file);
    } catch {
      return null;
    }
  }

  loadAll() {
    const files = this._listFiles();
    const list = [];
    for (const f of files) {
      const traj = parseJsonlFile(f.file);
      if (traj) list.push({ trajectory: traj, bytes: f.size, mtimeMs: f.mtimeMs });
    }
    list.sort((a, b) => {
      const ta = Date.parse((a.trajectory.metadata && a.trajectory.metadata.created_at) || '') || a.mtimeMs;
      const tb = Date.parse((b.trajectory.metadata && b.trajectory.metadata.created_at) || '') || b.mtimeMs;
      return tb - ta;
    });
    return list;
  }

  list({ limit = 50, offset = 0, agent = '', outcome = '', role = '' } = {}) {
    const all = this.loadAll();
    const filtered = all.filter(({ trajectory: t }) => {
      if (agent && t.source_agent !== agent) return false;
      if (outcome && (t.outcome && t.outcome.status) !== outcome) return false;
      if (role && t.agent_role !== role) return false;
      return true;
    });
    const safeOffset = Math.max(0, Math.floor(Number(offset) || 0));
    const safeLimit = Math.max(1, Math.min(500, Math.floor(Number(limit) || 50)));
    const items = filtered.slice(safeOffset, safeOffset + safeLimit).map(({ trajectory, bytes }) => summaryOf(trajectory, bytes));
    return { items, total: filtered.length, limit: safeLimit, offset: safeOffset };
  }

  getStats() {
    const all = this.loadAll();
    let completeCount = 0;
    let incompleteCount = 0;
    let assistantTurnCount = 0;
    let estimatedTrainableTokens = 0;
    let totalTokens = 0;
    let successCount = 0;
    let verifiedCount = 0;
    let thinkingCapturedCount = 0;
    let toolCallCount = 0;
    let storageBytes = 0;

    const byAgent = {};
    const byRole = {};
    const byOutcome = { success: 0, partial_success: 0, failed: 0, interrupted: 0, unverified: 0 };

    for (const { trajectory: t, bytes } of all) {
      storageBytes += bytes;
      const out = t.outcome || {};
      const te = (t.metadata && t.metadata.token_estimates) || {};
      const ts = (t.metadata && t.metadata.thinking_summary) || {};

      if (out.completion_state === 'incomplete') incompleteCount++;
      else completeCount++;

      const st = out.status || 'unverified';
      byOutcome[st] = (byOutcome[st] || 0) + 1;
      if (st === 'success') successCount++;
      if (out.verified) verifiedCount++;
      if (ts.has_thinking) thinkingCapturedCount++;

      const aTurns = Number(te.assistant_turns) || 0;
      const tTok = Number(te.trainable) || 0;
      const allTok = Number(te.total) || 0;
      const tc = Number(te.tool_calls) || 0;

      assistantTurnCount += aTurns;
      estimatedTrainableTokens += tTok;
      totalTokens += allTok;
      toolCallCount += tc;

      const ag = t.source_agent || 'unknown';
      if (!byAgent[ag]) byAgent[ag] = { count: 0, assistantTurns: 0, trainableTokens: 0 };
      byAgent[ag].count++;
      byAgent[ag].assistantTurns += aTurns;
      byAgent[ag].trainableTokens += tTok;

      const role = t.agent_role || 'solo';
      byRole[role] = (byRole[role] || 0) + 1;
    }

    const total = all.length;
    return {
      enabled: this.config.enabled,
      trajectoryCount: total,
      completeCount,
      incompleteCount,
      assistantTurnCount,
      estimatedTrainableTokens,
      totalTokens,
      successCount,
      verifiedCount,
      successRate: total ? Math.round((successCount / total) * 1000) / 10 : 0,
      verifiedRate: total ? Math.round((verifiedCount / total) * 1000) / 10 : 0,
      thinkingCapturedCount,
      thinkingCaptureRate: total ? Math.round((thinkingCapturedCount / total) * 1000) / 10 : 0,
      toolCallCount,
      byAgent,
      byRole,
      byOutcome,
      maskedDroppedCount: this._metrics.maskedDropped,
      collectorErrorCount: this._metrics.collectorErrors,
      storageBytes,
      maxSizeMb: this.config.maxSizeMb,
      retentionDays: this.config.retentionDays,
      storageDir: this.storageDir,
    };
  }

  deleteOne(trajectoryId) {
    const file = this.recordPath(trajectoryId);
    if (!fs.existsSync(file)) return false;
    fs.unlinkSync(file);
    return true;
  }

  deleteAll() {
    const files = this._listFiles();
    let count = 0;
    for (const f of files) {
      try {
        fs.unlinkSync(f.file);
        count++;
      } catch {
        /* ignore race */
      }
    }
    this._metrics = { maskedDropped: 0, collectorErrors: 0, dropReasons: {} };
    if (fs.existsSync(this.metricsFile)) {
      try {
        fs.unlinkSync(this.metricsFile);
      } catch {
        /* ignore */
      }
    }
    return count;
  }

  // Enforce retention period (days) and max size cap (MB)
  enforceLimits() {
    const files = this._listFiles();
    if (!files.length) return { deletedByAge: 0, deletedBySize: 0 };

    let deletedByAge = 0;
    let deletedBySize = 0;
    const now = Date.now();
    const maxAgeMs = this.config.retentionDays > 0 ? this.config.retentionDays * 86400 * 1000 : 0;

    const kept = [];
    for (const f of files) {
      if (maxAgeMs > 0 && now - f.mtimeMs > maxAgeMs) {
        try {
          fs.unlinkSync(f.file);
          deletedByAge++;
          continue;
        } catch {
          /* ignore */
        }
      }
      kept.push(f);
    }

    const maxBytes = this.config.maxSizeMb * 1024 * 1024;
    let totalBytes = kept.reduce((acc, f) => acc + f.size, 0);
    // kept is newest-first; evict oldest from the end
    while (totalBytes > maxBytes && kept.length > 0) {
      const oldest = kept.pop();
      try {
        fs.unlinkSync(oldest.file);
        totalBytes -= oldest.size;
        deletedBySize++;
      } catch {
        break;
      }
    }

    return { deletedByAge, deletedBySize };
  }
}
