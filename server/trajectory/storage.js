// Agent Trace Recorder — Crash-Safe Local Storage & Config.
// - Strictly local-only; NEVER transmits data externally.
// - OFF by default: creates zero files/folders while disabled.
// - Training dataset export (`trainingExportEnabled`) is an independent setting, OFF by default.
// - Non-destructive compatibility with legacy schema_version 1.0.0 JSONL records.
// - Re-evaluates provider policies and 3 distinct token counts (recorded / model-generated / training-eligible)
//   against the latest policy + DATA_DIR/trace-policy-overrides.json on read/stats.

import fs from 'node:fs';
import path from 'node:path';
import { PATH_MASK_MODES } from './masker.js';
import { SCHEMA_VERSION, computeOutcome, computeTokenEstimates } from './normalizer.js';
import { evaluateTrajectoryPolicy, loadPolicyOverrides, OVERRIDES_FILENAME } from './policy.js';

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
  trainingExportEnabled: false,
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
    if (!/^[a-z]+:\/\//i.test(trimmed)) storageDir = path.resolve(trimmed);
  }

  return {
    enabled: !!src.enabled,
    trainingExportEnabled: !!src.trainingExportEnabled,
    excludedProjects: [...excludedSet],
    projectModes,
    targets,
    pathMaskMode: PATH_MASK_MODES.includes(src.pathMaskMode) ? src.pathMaskMode : 'randomized',
    storageDir,
    maxSizeMb: clampInt(src.maxSizeMb, 10, 50000, DEFAULT_CONFIG.maxSizeMb),
    retentionDays: clampInt(src.retentionDays, 0, 3650, DEFAULT_CONFIG.retentionDays),
  };
}

const SAFE_ID_RE = /^[A-Za-z0-9_-]{4,80}$/;
const RETRYABLE_RENAME_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);

function sleepSyncMs(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    const until = Date.now() + ms;
    while (Date.now() < until) { /* brief busy fallback */ }
  }
}

// Crash-safe atomic write with Windows EPERM/EBUSY/EACCES rename retry + safe fallback.
export function atomicWriteFileSync(targetPath, content, { fsImpl = fs, maxRetries = 4, retryDelayMs = 15 } = {}) {
  const tmp = `${targetPath}.${process.pid}.${Date.now().toString(36)}.tmp`;
  fsImpl.writeFileSync(tmp, content, { encoding: 'utf8', mode: 0o600 });
  let lastErr = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      fsImpl.renameSync(tmp, targetPath);
      return { fallback: false, attempts: attempt + 1 };
    } catch (err) {
      lastErr = err;
      if (!err || !RETRYABLE_RENAME_CODES.has(err.code)) {
        try {
          fsImpl.rmSync(tmp, { force: true });
        } catch {
          /* ignore cleanup error */
        }
        throw err;
      }
      if (attempt < maxRetries && retryDelayMs > 0) sleepSyncMs(retryDelayMs * (attempt + 1));
    }
  }
  // All rename attempts hit transient Windows lock (EPERM/EBUSY/EACCES): fall back to direct write and clean up temp file
  try {
    fsImpl.writeFileSync(targetPath, content, { encoding: 'utf8', mode: 0o600 });
    return { fallback: true, attempts: maxRetries + 1, lastCode: lastErr && lastErr.code };
  } finally {
    try {
      fsImpl.rmSync(tmp, { force: true });
    } catch {
      /* ignore cleanup error */
    }
  }
}

function toList(val) {
  if (!val) return [];
  if (Array.isArray(val)) return val.map((x) => String(x || '').trim()).filter(Boolean);
  return String(val)
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);
}

function parseJsonlFile(filePath) {
  let text;
  try {
    text = fs.readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }

  // Fast path: normal completed traces end with a single `record_type: 'complete'` line.
  // Checking the last non-empty line first avoids parsing earlier `start` and `message` lines.
  let end = text.length;
  while (end > 0 && (text.charCodeAt(end - 1) === 10 || text.charCodeAt(end - 1) === 13 || text.charCodeAt(end - 1) === 32 || text.charCodeAt(end - 1) === 9)) {
    end--;
  }
  if (end > 0) {
    const lastNl = text.lastIndexOf('\n', end - 1);
    const lastLine = text.slice(lastNl + 1, end).trim();
    if (lastLine.startsWith('{') && lastLine.endsWith('}')) {
      try {
        const obj = JSON.parse(lastLine);
        if (obj && typeof obj === 'object') {
          if (obj.record_type === 'complete' && obj.trajectory && typeof obj.trajectory === 'object') {
            return obj.trajectory;
          }
          if (obj.schema_version && obj.trajectory_id && Array.isArray(obj.messages)) {
            return obj;
          }
        }
      } catch {
        /* fall through to full forward scan for incomplete / corrupt-tail recovery */
      }
    }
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
      completeRec = obj;
    }
  }

  if (completeRec) {
    return completeRec;
  }

  if (!startRec) return null;

  const token_estimates = computeTokenEstimates(messages, { trainingEligible: false });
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
      ...(startRec.policy ? { policy: startRec.policy } : {}),
      ...(Array.isArray(startRec.participants) ? { provenance: { status: 'unverified', participants: startRec.participants, has_mixed_models: false, has_restricted_upstream: false, reason: 'Incomplete trace recovered after abnormal exit.' } } : {}),
      license_eligibility: startRec.license_eligibility || {
        provider: startRec.provider || 'unknown',
        code_license: 'unknown',
        training_allowed: 'unverified',
        redistribution_allowed: 'unverified',
        notes: 'Incomplete trace recovered after abnormal exit.',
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

function tokenTripletOf(traj, trainingEligible) {
  const te = (traj.metadata && traj.metadata.token_estimates) || null;
  if (te && typeof te.recorded === 'number' && typeof te.model_generated === 'number') {
    const recorded = Number(te.recorded) || 0;
    const modelGenerated = Number(te.model_generated) || 0;
    return {
      recorded,
      modelGenerated,
      trainingEligible: trainingEligible ? modelGenerated : 0,
      assistantTurns: Number(te.assistant_turns) || 0,
      toolCalls: Number(te.tool_calls) || 0,
    };
  }
  // Recompute cleanly for legacy 1.0.0 records (without mutating stored files!)
  const est = computeTokenEstimates(Array.isArray(traj.messages) ? traj.messages : [], { trainingEligible });
  return {
    recorded: est.recorded,
    modelGenerated: est.model_generated,
    trainingEligible: est.training_eligible,
    assistantTurns: (te && Number(te.assistant_turns)) || est.assistant_turns,
    toolCalls: (te && Number(te.tool_calls)) || est.tool_calls,
  };
}

function summaryOf(traj, sizeBytes = 0, policyEval = null) {
  const ts = (traj.metadata && traj.metadata.thinking_summary) || {};
  const out = traj.outcome || {};
  const trainingAllowed = !!(policyEval && policyEval.policy.training_allowed && policyEval.provenance.status === 'verified');
  const tok = tokenTripletOf(traj, trainingAllowed);
  return {
    schema_version: traj.schema_version || '1.0.0',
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
    assistant_turns: tok.assistantTurns,
    tool_calls: tok.toolCalls,
    recorded_tokens: tok.recorded,
    model_generated_tokens: tok.modelGenerated,
    training_eligible_tokens: tok.trainingEligible,
    trainable_tokens: tok.trainingEligible,
    total_tokens: tok.recorded,
    training_allowed: trainingAllowed,
    training_status: policyEval ? policyEval.policy.training_status : 'unverified',
    provenance_status: policyEval ? policyEval.provenance.status : 'unverified',
    policy_basis: policyEval ? policyEval.policy.policy_basis : '',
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
    this._summaryCache = new Map();
    this._overridesCache = { rawText: undefined, version: 0, overrides: [] };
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
      if (!fs.existsSync(this.metricsFile)) {
        return { maskedDropped: 0, collectorErrors: 0, policySkipped: 0, dropReasons: {}, skipReasons: {} };
      }
      const parsed = JSON.parse(fs.readFileSync(this.metricsFile, 'utf8'));
      return {
        maskedDropped: Number(parsed.maskedDropped) || 0,
        collectorErrors: Number(parsed.collectorErrors) || 0,
        policySkipped: Number(parsed.policySkipped) || 0,
        dropReasons: parsed.dropReasons && typeof parsed.dropReasons === 'object' ? parsed.dropReasons : {},
        skipReasons: parsed.skipReasons && typeof parsed.skipReasons === 'object' ? parsed.skipReasons : {},
      };
    } catch {
      return { maskedDropped: 0, collectorErrors: 0, policySkipped: 0, dropReasons: {}, skipReasons: {} };
    }
  }

  _saveMetrics() {
    try {
      fs.mkdirSync(this.storageDir, { recursive: true });
      atomicWriteFileSync(this.metricsFile, JSON.stringify(this._metrics, null, 2));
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
      if (!patch.projectModes) {
        const nextModes = {};
        for (const p of patch.excludedProjects) {
          const norm = normalizeProjectPath(p);
          if (norm) nextModes[norm] = 'exclude';
        }
        merged.projectModes = nextModes;
      }
    }
    const prevStorageDir = this.storageDir;
    this.config = sanitizeConfig(merged);
    if (this.storageDir !== prevStorageDir) {
      this._summaryCache.clear();
    }
    fs.mkdirSync(this.dataDir, { recursive: true });
    atomicWriteFileSync(this.configFile, JSON.stringify(this.config, null, 2));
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

  async appendRecord(trajectoryId, recordObj) {
    const file = this.recordPath(trajectoryId);
    await fs.promises.mkdir(this.recordsDir, { recursive: true });
    const line = `${JSON.stringify(recordObj)}\n`;
    await fs.promises.appendFile(file, line, { encoding: 'utf8', mode: 0o600 });
    this._summaryCache.delete(trajectoryId);
  }

  async discard(trajectoryId) {
    this._summaryCache.delete(trajectoryId);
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

  incrementPolicySkipped(reason = 'collection_restricted') {
    this._metrics.policySkipped = (this._metrics.policySkipped || 0) + 1;
    const key = String(reason || 'collection_restricted').slice(0, 40);
    this._metrics.skipReasons[key] = (this._metrics.skipReasons[key] || 0) + 1;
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

  _loadOverridesCached() {
    const file = path.join(this.dataDir, OVERRIDES_FILENAME);
    let rawText = null;
    try {
      if (fs.existsSync(file)) rawText = fs.readFileSync(file, 'utf8');
    } catch {
      rawText = null;
    }
    if (this._overridesCache.rawText !== rawText) {
      const loaded = loadPolicyOverrides(this.dataDir);
      this._overridesCache = {
        rawText,
        version: this._overridesCache.version + 1,
        overrides: loaded.overrides,
      };
    }
    return this._overridesCache;
  }

  _getSummaryEntries() {
    const ov = this._loadOverridesCached();
    const files = this._listFiles();
    const seen = new Set();
    const entries = [];

    for (const f of files) {
      seen.add(f.id);
      let cached = this._summaryCache.get(f.id);
      if (
        !cached ||
        cached.file !== f.file ||
        cached.size !== f.size ||
        cached.mtimeMs !== f.mtimeMs ||
        cached.overrideVersion !== ov.version
      ) {
        const traj = parseJsonlFile(f.file);
        if (!traj) {
          cached = {
            file: f.file,
            size: f.size,
            mtimeMs: f.mtimeMs,
            overrideVersion: ov.version,
            invalid: true,
          };
        } else {
          const ev = evaluateTrajectoryPolicy(traj, { overrides: ov.overrides });
          const summary = summaryOf(traj, f.size, ev);
          const createdMs = Date.parse(summary.created_at || '') || f.mtimeMs;
          const trainingAllowed = !!(ev.policy.collection_allowed && ev.policy.training_allowed && ev.provenance.status === 'verified');
          cached = {
            file: f.file,
            size: f.size,
            mtimeMs: f.mtimeMs,
            overrideVersion: ov.version,
            invalid: false,
            createdMs,
            summary,
            collectionAllowed: ev.policy.collection_allowed !== false,
            trainingAllowed,
            trainingStatus: ev.policy.training_status,
            provenanceStatus: ev.provenance.status,
          };
        }
        this._summaryCache.set(f.id, cached);
      }
      if (!cached.invalid) entries.push(cached);
    }

    if (this._summaryCache.size > seen.size) {
      for (const id of this._summaryCache.keys()) {
        if (!seen.has(id)) this._summaryCache.delete(id);
      }
    }

    entries.sort((a, b) => b.createdMs - a.createdMs);
    return entries;
  }

  _listFromEntries(entries, { limit = 50, offset = 0, agent = '', outcome = '', role = '' } = {}) {
    const outcomes = toList(outcome);
    const filtered = entries.filter(({ summary: s }) => {
      if (agent && s.source_agent !== agent) return false;
      if (outcomes.length && !outcomes.includes(s.outcome)) return false;
      if (role && s.agent_role !== role) return false;
      return true;
    });
    const safeOffset = Math.max(0, Math.floor(Number(offset) || 0));
    const safeLimit = Math.max(1, Math.min(500, Math.floor(Number(limit) || 50)));
    const items = filtered.slice(safeOffset, safeOffset + safeLimit).map((e) => e.summary);
    return { items, total: filtered.length, limit: safeLimit, offset: safeOffset };
  }

  list(query = {}) {
    return this._listFromEntries(this._getSummaryEntries(), query);
  }

  _statsFromEntries(entries) {
    let completeCount = 0;
    let incompleteCount = 0;
    let assistantTurnCount = 0;
    let recordedTokens = 0;
    let modelGeneratedTokens = 0;
    let trainingEligibleTokens = 0;
    let debugCollectableCount = 0;
    let trainingEligibleCount = 0;
    let trainingRestrictedCount = 0;
    let trainingUnverifiedCount = 0;
    let mixedRestrictedCount = 0;
    let successCount = 0;
    let verifiedCount = 0;
    let thinkingCapturedCount = 0;
    let toolCallCount = 0;
    let storageBytes = 0;

    const byAgent = {};
    const byRole = {};
    const byOutcome = { success: 0, partial_success: 0, failed: 0, interrupted: 0, unverified: 0 };

    for (const entry of entries) {
      const s = entry.summary;
      storageBytes += entry.size;
      const trainingAllowed = entry.trainingAllowed;

      if (entry.collectionAllowed) debugCollectableCount++;
      if (trainingAllowed) trainingEligibleCount++;
      else if (entry.provenanceStatus === 'mixed_restricted') {
        mixedRestrictedCount++;
        trainingRestrictedCount++;
      } else if (entry.trainingStatus === 'restricted') {
        trainingRestrictedCount++;
      } else {
        trainingUnverifiedCount++;
      }

      if (s.completion_state === 'incomplete') incompleteCount++;
      else completeCount++;

      const st = s.outcome || 'unverified';
      byOutcome[st] = (byOutcome[st] || 0) + 1;
      if (st === 'success') successCount++;
      if (s.verified) verifiedCount++;
      if (s.has_thinking) thinkingCapturedCount++;

      const recTok = s.recorded_tokens || 0;
      const genTok = s.model_generated_tokens || 0;
      const eligTok = trainingAllowed ? genTok : 0;
      const turns = s.assistant_turns || 0;
      const tools = s.tool_calls || 0;

      assistantTurnCount += turns;
      recordedTokens += recTok;
      modelGeneratedTokens += genTok;
      trainingEligibleTokens += eligTok;
      toolCallCount += tools;

      const ag = s.source_agent || 'unknown';
      if (!byAgent[ag]) {
        byAgent[ag] = {
          count: 0,
          assistantTurns: 0,
          recordedTokens: 0,
          modelGeneratedTokens: 0,
          trainingEligibleTokens: 0,
          trainableTokens: 0,
          trainingEligibleCount: 0,
        };
      }
      byAgent[ag].count++;
      byAgent[ag].assistantTurns += turns;
      byAgent[ag].recordedTokens += recTok;
      byAgent[ag].modelGeneratedTokens += genTok;
      byAgent[ag].trainingEligibleTokens += eligTok;
      byAgent[ag].trainableTokens += eligTok;
      if (trainingAllowed) byAgent[ag].trainingEligibleCount++;

      const role = s.agent_role || 'solo';
      byRole[role] = (byRole[role] || 0) + 1;
    }

    const total = entries.length;
    return {
      enabled: this.config.enabled,
      trainingExportEnabled: this.config.trainingExportEnabled,
      trajectoryCount: total,
      completeCount,
      incompleteCount,
      debugCollectableCount,
      trainingEligibleCount,
      trainingRestrictedCount,
      trainingUnverifiedCount,
      mixedRestrictedCount,
      assistantTurnCount,
      recordedTokens,
      modelGeneratedTokens,
      trainingEligibleTokens,
      totalTokens: recordedTokens,
      estimatedTrainableTokens: trainingEligibleTokens,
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
      policySkippedCount: this._metrics.policySkipped || 0,
      collectorErrorCount: this._metrics.collectorErrors,
      storageBytes,
      maxSizeMb: this.config.maxSizeMb,
      retentionDays: this.config.retentionDays,
      storageDir: this.storageDir,
    };
  }

  getStats() {
    return this._statsFromEntries(this._getSummaryEntries());
  }

  getOverview(query = {}) {
    const entries = this._getSummaryEntries();
    return {
      stats: this._statsFromEntries(entries),
      list: this._listFromEntries(entries, query),
    };
  }

  deleteOne(trajectoryId) {
    const file = this.recordPath(trajectoryId);
    this._summaryCache.delete(trajectoryId);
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
    this._summaryCache.clear();
    this._metrics = { maskedDropped: 0, collectorErrors: 0, policySkipped: 0, dropReasons: {}, skipReasons: {} };
    if (fs.existsSync(this.metricsFile)) {
      try {
        fs.unlinkSync(this.metricsFile);
      } catch {
        /* ignore */
      }
    }
    return count;
  }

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
          this._summaryCache.delete(f.id);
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
    while (totalBytes > maxBytes && kept.length > 0) {
      const oldest = kept.pop();
      try {
        fs.unlinkSync(oldest.file);
        this._summaryCache.delete(oldest.id);
        totalBytes -= oldest.size;
        deletedBySize++;
      } catch {
        break;
      }
    }

    return { deletedByAge, deletedBySize };
  }
}
