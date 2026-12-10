// Agent Trace Recorder — Dual-Mode Exporter (Debug/Audit vs Training) with Mandatory Policy & Audit Gates.
// - Mode 1 ("debug" / format "debug_trace"):
//     * For local debugging, audit, and reproduction.
//     * Strips training fields (`loss_mask`, `trainable`, `loss_mask_eligible`, `is_model_output`).
//     * Adds `export_purpose: "debug_audit"` and `policy_version`.
//     * Available even when `trainingExportEnabled` is false (still gated by mandatory auditTrajectory()).
// - Mode 2 ("training" / formats "full", "openai_messages", "assistant_turns", "gm_only", "worker_only"):
//     * Requires independent setting `trainingExportEnabled: true` (default OFF).
//     * Enforces mandatory Training Policy Gate independent of `licenseFilter` ("all" CANNOT bypass it).
//     * Re-evaluates every trajectory against latest policy + DATA_DIR/trace-policy-overrides.json.
//     * Excludes restricted, unverified, mixed_restricted, and unprovenanced legacy records.
// - Both modes unconditionally re-run `auditTrajectory()` inside `exportJsonl()` and refuse export
//   if any critical secret or unmasked user path is detected (no audit bypass path exists).

import { auditTrajectory, remaskTrajectoryPaths } from './masker.js';
import { SCHEMA_VERSION } from './normalizer.js';
import { evaluateTrajectoryPolicy, loadPolicyOverrides, POLICY_VERSION } from './policy.js';

export const DEBUG_EXPORT_FORMATS = ['debug_trace'];
export const TRAINING_EXPORT_FORMATS = ['full', 'openai_messages', 'assistant_turns', 'gm_only', 'worker_only'];
export const EXPORT_FORMATS = [...DEBUG_EXPORT_FORMATS, ...TRAINING_EXPORT_FORMATS];
export const LICENSE_FILTERS = ['all', 'with_agreement', 'permissive_code'];

const PERMISSIVE_LICENSES_RE = /\b(?:MIT|Apache-2\.0|BSD-2-Clause|BSD-3-Clause|ISC|Unlicense|CC0-1\.0|0BSD|MPL-2\.0)\b/i;

function toList(val) {
  if (!val) return [];
  if (Array.isArray(val)) return val.map((x) => String(x || '').trim()).filter(Boolean);
  return String(val)
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);
}

function trajectoryToolsUsed(traj) {
  const names = new Set();
  for (const m of Array.isArray(traj.messages) ? traj.messages : []) {
    if (m && Array.isArray(m.tool_calls)) {
      for (const tc of m.tool_calls) {
        const n = tc && tc.function && tc.function.name;
        if (n) names.add(String(n));
      }
    }
    if (m && m.role === 'tool' && m.name) names.add(String(m.name));
  }
  return names;
}

export function resolveExportMode(options = {}) {
  const fmt = typeof options.format === 'string' && EXPORT_FORMATS.includes(options.format)
    ? options.format
    : options.exportMode === 'debug'
      ? 'debug_trace'
      : 'full';
  if (options.exportMode === 'debug' || fmt === 'debug_trace') {
    return { exportMode: 'debug', format: 'debug_trace' };
  }
  const safeFmt = TRAINING_EXPORT_FORMATS.includes(fmt) ? fmt : 'full';
  return { exportMode: 'training', format: safeFmt };
}

// Mandatory Training Policy Gate — independent of user filters (`licenseFilter: "all"` CANNOT bypass this!)
export function passesTrainingPolicyGate(traj, evalCtx = {}) {
  const evaluation = evalCtx.evaluation || evaluateTrajectoryPolicy(traj, {
    dataDir: evalCtx.dataDir || '',
    overrides: evalCtx.overrides || null,
  });
  const pol = evaluation.policy;
  const prov = evaluation.provenance;

  if (!pol.collection_allowed) {
    return { allowed: false, code: 'collection_restricted', reason: pol.policy_basis, evaluation };
  }
  if (prov.status === 'mixed_restricted') {
    return { allowed: false, code: 'mixed_restricted', reason: prov.reason, evaluation };
  }
  if (!pol.training_allowed || pol.training_status !== 'allowed') {
    const code = pol.training_status === 'restricted' ? 'training_restricted' : 'training_unverified';
    return { allowed: false, code, reason: pol.policy_basis, evaluation };
  }
  if (prov.status !== 'verified') {
    return { allowed: false, code: 'provenance_unverified', reason: prov.reason, evaluation };
  }
  if (!pol.custom_agreement || !pol.custom_agreement.agreement_ref) {
    return { allowed: false, code: 'missing_agreement', reason: 'Missing custom agreement reference; denied fail-closed.', evaluation };
  }
  return { allowed: true, code: 'allowed', reason: pol.policy_basis, evaluation };
}

// Optional user-selected filters (applied ONLY AFTER mandatory policy gate for training exports)
export function matchesFilters(traj, filters = {}, evaluation = null) {
  if (!traj || typeof traj !== 'object') return false;
  const f = filters || {};

  const compState = (traj.outcome && traj.outcome.completion_state) || 'complete';
  if (!f.includeIncomplete && compState === 'incomplete') return false;

  if (f.format === 'gm_only' && !['gm', 'orchestrator'].includes(traj.agent_role)) return false;
  if (f.format === 'worker_only' && !['worker', 'swarm_worker', 'solo'].includes(traj.agent_role)) return false;

  const agents = toList(f.agent);
  if (agents.length && !agents.includes(String(traj.source_agent || ''))) return false;

  if (f.model && typeof f.model === 'string' && f.model.trim()) {
    const q = f.model.trim().toLowerCase();
    if (!String(traj.source_model || '').toLowerCase().includes(q)) return false;
  }

  const outcomes = toList(f.outcome);
  const st = (traj.outcome && traj.outcome.status) || 'unverified';
  if (outcomes.length && !outcomes.includes(st)) return false;

  if (f.verifiedOnly && !(traj.outcome && traj.outcome.verified)) return false;

  const ts = (traj.metadata && traj.metadata.thinking_summary) || {};
  const hasThinking = !!ts.has_thinking;
  const types = Array.isArray(ts.types) ? ts.types : [];
  if (f.hasThinking === true || f.hasThinking === 'yes') {
    if (!hasThinking) return false;
  } else if (f.hasThinking === false || f.hasThinking === 'no') {
    if (hasThinking) return false;
  } else if (f.hasThinking === 'complete') {
    if (!hasThinking || !types.includes('complete')) return false;
  }

  const tools = toList(f.tool);
  if (tools.length) {
    const used = trajectoryToolsUsed(traj);
    if (!tools.some((tName) => used.has(tName))) return false;
  }

  const langs = toList(f.language).map((x) => x.toLowerCase());
  if (langs.length) {
    const tLangs = ((traj.environment && Array.isArray(traj.environment.languages)) ? traj.environment.languages : []).map((x) => String(x).toLowerCase());
    if (!langs.some((l) => tLangs.includes(l))) return false;
  }

  const te = (traj.metadata && traj.metadata.token_estimates) || {};
  const tokens = Number(te.recorded) || Number(te.total) || Number(te.model_generated) || 0;
  if (f.minTokens != null && f.minTokens !== '' && Number.isFinite(Number(f.minTokens))) {
    if (tokens < Number(f.minTokens)) return false;
  }
  if (f.maxTokens != null && f.maxTokens !== '' && Number.isFinite(Number(f.maxTokens))) {
    if (tokens > Number(f.maxTokens)) return false;
  }

  const createdMs = Date.parse((traj.metadata && traj.metadata.created_at) || '');
  if (f.fromDate && Number.isFinite(createdMs)) {
    const fromMs = Date.parse(String(f.fromDate));
    if (Number.isFinite(fromMs) && createdMs < fromMs) return false;
  }
  if (f.toDate && Number.isFinite(createdMs)) {
    let toStr = String(f.toDate).trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(toStr)) toStr = `${toStr}T23:59:59.999Z`;
    const toMs = Date.parse(toStr);
    if (Number.isFinite(toMs) && createdMs > toMs) return false;
  }

  // Optional narrowing license filter (NEVER relaxes Training Policy Gate!)
  const pol = evaluation ? evaluation.policy : ((traj.metadata && traj.metadata.policy) || {});
  const codeLic = pol.code_license || ((traj.metadata && traj.metadata.license_eligibility && traj.metadata.license_eligibility.code_license) || '');
  const lf = f.licenseFilter || 'all';
  if (lf === 'permissive_code') {
    if (!PERMISSIVE_LICENSES_RE.test(String(codeLic))) return false;
  } else if (lf === 'with_agreement') {
    if (!pol.custom_agreement || !pol.custom_agreement.agreement_ref) return false;
  }

  return true;
}

// Strip all training-specific fields for debug/audit trace export
function toDebugMessage(m) {
  if (!m || typeof m !== 'object') return null;
  const base = {
    role: m.role,
    content: m.content ?? null,
    ...(m.origin ? { origin: m.origin } : {}),
    ...(m.timestamp ? { timestamp: m.timestamp } : {}),
  };
  if (m.role === 'assistant') {
    return {
      ...base,
      reasoning_content: m.reasoning_content ?? null,
      reasoning_type: m.reasoning_type || 'unavailable',
      ...(Array.isArray(m.tool_calls) && m.tool_calls.length ? { tool_calls: m.tool_calls } : {}),
    };
  }
  if (m.role === 'tool') {
    return {
      ...base,
      tool_call_id: m.tool_call_id || '',
      name: m.name || '',
      ok: m.ok !== false,
      duration_ms: typeof m.duration_ms === 'number' ? m.duration_ms : null,
    };
  }
  return base;
}

function isModelOutputMessage(m) {
  if (!m || m.role !== 'assistant') return false;
  if (typeof m.loss_mask_eligible === 'boolean') return m.loss_mask_eligible;
  if (typeof m.is_model_output === 'boolean') return m.is_model_output;
  if (typeof m.trainable === 'boolean') return m.trainable;
  return true;
}

function toTrainingMessage(m) {
  if (!m || typeof m !== 'object') return null;
  const eligible = isModelOutputMessage(m);
  if (m.role === 'assistant') {
    const out = {
      role: 'assistant',
      content: m.content ?? null,
      reasoning_content: m.reasoning_content ?? null,
      reasoning_type: m.reasoning_type || 'unavailable',
      loss_mask_eligible: eligible,
      is_model_output: eligible,
    };
    if (Array.isArray(m.tool_calls) && m.tool_calls.length) {
      out.tool_calls = m.tool_calls;
    }
    return out;
  }
  if (m.role === 'tool') {
    return {
      role: 'tool',
      tool_call_id: m.tool_call_id || '',
      name: m.name || '',
      content: typeof m.content === 'string' ? m.content : String(m.content ?? ''),
      loss_mask_eligible: false,
      is_model_output: false,
    };
  }
  return {
    role: m.role === 'system' ? 'system' : 'user',
    content: typeof m.content === 'string' ? m.content : String(m.content ?? ''),
    loss_mask_eligible: false,
    is_model_output: false,
  };
}

// Convert one trajectory into 0..N JSONL records for the chosen format
export function formatTrajectoryRecords(traj, format = 'debug_trace', evaluation = null) {
  const fmt = EXPORT_FORMATS.includes(format) ? format : 'debug_trace';
  const rawMsgs = Array.isArray(traj.messages) ? traj.messages : [];
  const pol = evaluation ? evaluation.policy : ((traj.metadata && traj.metadata.policy) || {});
  const prov = evaluation ? evaluation.provenance : ((traj.metadata && traj.metadata.provenance) || null);

  if (fmt === 'debug_trace') {
    return [{
      schema_version: traj.schema_version || SCHEMA_VERSION,
      export_purpose: 'debug_audit',
      format: 'debug_trace',
      policy_version: pol.policy_version || POLICY_VERSION,
      trajectory_id: traj.trajectory_id,
      session_id: traj.session_id || '',
      task_id: traj.task_id || '',
      parent_task_id: traj.parent_task_id ?? null,
      agent_role: traj.agent_role || 'solo',
      source_agent: traj.source_agent || 'unknown',
      source_model: traj.source_model || 'unknown',
      environment: traj.environment || {},
      tools: Array.isArray(traj.tools) ? traj.tools : [],
      messages: rawMsgs.map(toDebugMessage).filter(Boolean),
      outcome: traj.outcome || {},
      artifacts: traj.artifacts || {},
      policy_status: {
        model_provider: pol.model_provider || 'unknown',
        execution_harness: pol.execution_harness || 'unknown',
        collection_allowed: pol.collection_allowed !== false,
        training_allowed: !!pol.training_allowed,
        training_status: pol.training_status || 'unverified',
        provenance_status: prov ? prov.status : 'unverified',
        policy_basis: pol.policy_basis || '',
      },
      created_at: (traj.metadata && traj.metadata.created_at) || '',
    }];
  }

  const trMsgs = rawMsgs.map(toTrainingMessage).filter(Boolean);
  const lossMask = trMsgs.map((m) => !!m.loss_mask_eligible);

  if (fmt === 'full') {
    return [{
      ...traj,
      export_purpose: 'training',
      policy_version: pol.policy_version || POLICY_VERSION,
      messages: trMsgs,
      metadata: {
        ...(traj.metadata || {}),
        policy: pol,
        provenance: prov,
      },
    }];
  }

  if (fmt === 'openai_messages') {
    return [{
      schema_version: traj.schema_version || SCHEMA_VERSION,
      export_purpose: 'training',
      format: 'openai_messages',
      policy_version: pol.policy_version || POLICY_VERSION,
      trajectory_id: traj.trajectory_id,
      session_id: traj.session_id,
      task_id: traj.task_id,
      parent_task_id: traj.parent_task_id ?? null,
      agent_role: traj.agent_role,
      source_agent: traj.source_agent,
      source_model: traj.source_model,
      outcome: (traj.outcome && traj.outcome.status) || 'unverified',
      verified: !!(traj.outcome && traj.outcome.verified),
      tools: Array.isArray(traj.tools) ? traj.tools : [],
      messages: trMsgs,
      loss_mask: lossMask,
      policy: {
        policy_version: pol.policy_version || POLICY_VERSION,
        policy_basis: pol.policy_basis || '',
        custom_agreement: pol.custom_agreement || null,
      },
    }];
  }

  if (fmt === 'assistant_turns') {
    const records = [];
    let turnIndex = 0;
    for (let i = 0; i < trMsgs.length; i++) {
      const m = trMsgs[i];
      if (m.role !== 'assistant' || !m.loss_mask_eligible) continue;
      records.push({
        schema_version: traj.schema_version || SCHEMA_VERSION,
        export_purpose: 'training',
        format: 'assistant_turns',
        policy_version: pol.policy_version || POLICY_VERSION,
        trajectory_id: traj.trajectory_id,
        turn_index: turnIndex++,
        task_id: traj.task_id,
        parent_task_id: traj.parent_task_id ?? null,
        agent_role: traj.agent_role,
        source_agent: traj.source_agent,
        source_model: traj.source_model,
        outcome: (traj.outcome && traj.outcome.status) || 'unverified',
        verified: !!(traj.outcome && traj.outcome.verified),
        tools: Array.isArray(traj.tools) ? traj.tools : [],
        context_messages: trMsgs.slice(0, i),
        target: m,
        policy: {
          policy_version: pol.policy_version || POLICY_VERSION,
          policy_basis: pol.policy_basis || '',
          custom_agreement: pol.custom_agreement || null,
        },
      });
    }
    return records;
  }

  if (fmt === 'gm_only') {
    if (!['gm', 'orchestrator'].includes(traj.agent_role)) return [];
    return [{
      schema_version: traj.schema_version || SCHEMA_VERSION,
      export_purpose: 'training',
      format: 'gm_only',
      policy_version: pol.policy_version || POLICY_VERSION,
      trajectory_id: traj.trajectory_id,
      session_id: traj.session_id,
      task_id: traj.task_id,
      parent_task_id: traj.parent_task_id ?? null,
      agent_role: traj.agent_role,
      source_agent: traj.source_agent,
      source_model: traj.source_model,
      outcome: traj.outcome,
      tools: Array.isArray(traj.tools) ? traj.tools : [],
      messages: trMsgs,
      loss_mask: lossMask,
      gm_decisions: (traj.artifacts && traj.artifacts.gm_decisions) || [],
      inter_agent_messages: (traj.artifacts && traj.artifacts.inter_agent_messages) || [],
      task_dependencies: (traj.artifacts && traj.artifacts.task_dependencies) || [],
      policy: {
        policy_version: pol.policy_version || POLICY_VERSION,
        policy_basis: pol.policy_basis || '',
        custom_agreement: pol.custom_agreement || null,
      },
    }];
  }

  if (fmt === 'worker_only') {
    if (!['worker', 'swarm_worker', 'solo'].includes(traj.agent_role)) return [];
    return [{
      schema_version: traj.schema_version || SCHEMA_VERSION,
      export_purpose: 'training',
      format: 'worker_only',
      policy_version: pol.policy_version || POLICY_VERSION,
      trajectory_id: traj.trajectory_id,
      session_id: traj.session_id,
      task_id: traj.task_id,
      parent_task_id: traj.parent_task_id ?? null,
      agent_role: traj.agent_role,
      source_agent: traj.source_agent,
      source_model: traj.source_model,
      environment: traj.environment,
      outcome: traj.outcome,
      tools: Array.isArray(traj.tools) ? traj.tools : [],
      messages: trMsgs,
      loss_mask: lossMask,
      git_diff: (traj.artifacts && traj.artifacts.git_diff) || [],
      test_results: (traj.outcome && traj.outcome.test_results) || [],
      error_recoveries: (traj.outcome && traj.outcome.error_recoveries) || [],
      policy: {
        policy_version: pol.policy_version || POLICY_VERSION,
        policy_basis: pol.policy_basis || '',
        custom_agreement: pol.custom_agreement || null,
      },
    }];
  }

  return [];
}

// Shared evaluation, policy gate, filtering, and mandatory audit pipeline used by BOTH reviewExport() and exportJsonl().
function prepareExport(trajectories, options = {}) {
  const { exportMode, format } = resolveExportMode(options);
  const list = Array.isArray(trajectories) ? trajectories : [];
  const dataDir = options.dataDir || '';
  const overrideList = Array.isArray(options.overrides)
    ? options.overrides
    : dataDir
      ? loadPolicyOverrides(dataDir).overrides
      : [];

  // Enforce independent trainingExportEnabled flag for training mode
  if (exportMode === 'training' && options.trainingExportEnabled === false) {
    return {
      ok: false,
      blocked: true,
      code: 'TRAINING_EXPORT_DISABLED',
      error: 'Training dataset export is disabled (trainingExportEnabled is OFF).',
      exportMode,
      format,
      policyVersion: POLICY_VERSION,
      totalScanned: list.length,
      matched: [],
      excludedByPolicyCount: 0,
      excludedByPolicy: [],
      criticalWarnings: [],
      warnings: [],
    };
  }

  const filters = { ...(options.filters || options), format };
  const matched = [];
  const excludedByPolicy = [];
  const warnings = [];
  const criticalWarnings = [];

  for (const t of list) {
    if (!t || typeof t !== 'object') continue;
    const evaluation = evaluateTrajectoryPolicy(t, { overrides: overrideList });

    // Gate 1: Mandatory policy gate (independent of matchesFilters & licenseFilter)
    if (exportMode === 'debug') {
      if (evaluation.policy.collection_allowed === false) {
        excludedByPolicy.push({ trajectory_id: t.trajectory_id, code: 'collection_restricted', reason: evaluation.policy.policy_basis });
        continue;
      }
    } else {
      const gate = passesTrainingPolicyGate(t, { evaluation });
      if (!gate.allowed) {
        excludedByPolicy.push({ trajectory_id: t.trajectory_id, code: gate.code, reason: gate.reason });
        continue;
      }
    }

    // Gate 2: Optional user filters
    if (!matchesFilters(t, filters, evaluation)) continue;

    // Gate 2.5: Safe, idempotent in-memory path re-masking for previously saved traces (e.g. legacy /c/Users/...).
    // Deliberately paths-only: never hides leaked secrets, and original JSONL files on disk are never mutated.
    const candidate = options.remaskPaths === false
      ? t
      : remaskTrajectoryPaths(t, { mode: options.pathMaskMode || 'randomized' });

    // Gate 3: Mandatory auditTrajectory() check (NO bypass flag exists!)
    const audit = auditTrajectory(candidate);
    if (!audit.clean) {
      for (const w of audit.warnings) {
        const entry = { trajectory_id: candidate.trajectory_id, kind: w.kind, severity: w.severity || 'warning', detail: w.detail };
        if (warnings.length < 40) warnings.push(entry);
        if (w.severity === 'critical') criticalWarnings.push(entry);
      }
    }

    const records = formatTrajectoryRecords(candidate, format, evaluation);
    if (!records.length) continue;

    // Also audit formatted output records to ensure zero critical secrets or raw paths appear in emitted payload
    for (const rec of records) {
      const recAudit = auditTrajectory(rec);
      if (recAudit.hasCritical) {
        for (const cw of recAudit.criticalWarnings) {
          if (!criticalWarnings.some((x) => x.trajectory_id === candidate.trajectory_id && x.kind === cw.kind)) {
            criticalWarnings.push({ trajectory_id: candidate.trajectory_id, kind: cw.kind, severity: 'critical', detail: cw.detail });
          }
        }
      }
    }

    matched.push({ trajectory: candidate, evaluation, records });
  }

  return {
    ok: criticalWarnings.length === 0,
    blocked: criticalWarnings.length > 0,
    code: criticalWarnings.length > 0 ? 'AUDIT_FAILED' : null,
    error: criticalWarnings.length > 0
      ? `Export blocked: mandatory security audit detected ${criticalWarnings.length} critical finding(s).`
      : null,
    exportMode,
    format,
    policyVersion: POLICY_VERSION,
    totalScanned: list.length,
    matched,
    excludedByPolicyCount: excludedByPolicy.length,
    excludedByPolicy,
    criticalWarnings,
    warnings,
  };
}

// Pre-export review / audit check (shares exact policy & audit logic with exportJsonl)
export function reviewExport(trajectories, options = {}) {
  const prep = prepareExport(trajectories, options);
  const byAgent = {};
  const byOutcome = {};
  const byPolicyStatus = {};
  let estimatedLines = 0;
  let estimatedRecordedTokens = 0;
  let estimatedModelGeneratedTokens = 0;
  let estimatedTrainableTokens = 0;
  const samples = [];

  for (const { trajectory: t, evaluation, records } of prep.matched) {
    estimatedLines += records.length;
    if (samples.length < 3 && records.length > 0) {
      samples.push(records[0]);
    }
    const te = (t.metadata && t.metadata.token_estimates) || {};
    const recTok = Number(te.recorded) || Number(te.total) || 0;
    const genTok = Number(te.model_generated) || Number(te.trainable) || 0;
    estimatedRecordedTokens += recTok;
    estimatedModelGeneratedTokens += genTok;
    if (prep.exportMode === 'training') {
      estimatedTrainableTokens += genTok;
    }

    const ag = t.source_agent || 'unknown';
    byAgent[ag] = (byAgent[ag] || 0) + 1;

    const oc = (t.outcome && t.outcome.status) || 'unverified';
    byOutcome[oc] = (byOutcome[oc] || 0) + 1;

    const ps = evaluation.policy.training_status || 'unverified';
    byPolicyStatus[ps] = (byPolicyStatus[ps] || 0) + 1;
  }

  return {
    ok: prep.ok,
    blocked: prep.blocked,
    code: prep.code,
    error: prep.error,
    exportMode: prep.exportMode,
    format: prep.format,
    policyVersion: prep.policyVersion,
    totalScanned: prep.totalScanned,
    matchedCount: prep.matched.length,
    excludedByPolicyCount: prep.excludedByPolicyCount,
    excludedByPolicy: prep.excludedByPolicy.slice(0, 20),
    estimatedLines,
    estimatedRecordedTokens,
    estimatedModelGeneratedTokens,
    estimatedTrainableTokens,
    clean: prep.warnings.length === 0,
    hasCritical: prep.criticalWarnings.length > 0,
    criticalCount: prep.criticalWarnings.length,
    criticalWarnings: prep.criticalWarnings.slice(0, 20),
    warningCount: prep.warnings.length,
    warnings: prep.warnings.slice(0, 25),
    breakdown: { byAgent, byOutcome, byPolicyStatus },
    samples,
  };
}

// Generate JSONL export payload (ALWAYS re-evaluates policy + mandatory auditTrajectory())
export function exportJsonl(trajectories, options = {}) {
  const prep = prepareExport(trajectories, options);
  const date = new Date().toISOString().slice(0, 10);
  const prefix = prep.exportMode === 'debug' ? 'crunch-traces-debug' : `crunch-training-${prep.format}`;

  if (prep.blocked) {
    return {
      ok: false,
      blocked: true,
      code: prep.code,
      error: prep.error,
      exportMode: prep.exportMode,
      format: prep.format,
      policyVersion: prep.policyVersion,
      filename: `${prefix}-${date}.jsonl`,
      trajectoryCount: 0,
      excludedByPolicyCount: prep.excludedByPolicyCount,
      lineCount: 0,
      criticalWarnings: prep.criticalWarnings,
      jsonl: '',
    };
  }

  const lines = [];
  for (const { records } of prep.matched) {
    for (const rec of records) {
      lines.push(JSON.stringify(rec));
    }
  }

  return {
    ok: true,
    blocked: false,
    code: null,
    error: null,
    exportMode: prep.exportMode,
    format: prep.format,
    policyVersion: prep.policyVersion,
    filename: `${prefix}-${date}.jsonl`,
    trajectoryCount: prep.matched.length,
    excludedByPolicyCount: prep.excludedByPolicyCount,
    lineCount: lines.length,
    criticalWarnings: [],
    jsonl: lines.length ? `${lines.join('\n')}\n` : '',
  };
}

// Schema validation helper for exported JSONL lines (used in automated tests)
export function validateExportLine(line, format = 'full') {
  const errors = [];
  let obj;
  try {
    obj = typeof line === 'string' ? JSON.parse(line) : line;
  } catch (err) {
    return { ok: false, errors: [`invalid_json:${err.message}`] };
  }
  if (!obj || typeof obj !== 'object') return { ok: false, errors: ['not_an_object'] };
  if (!obj.schema_version) errors.push('missing schema_version');
  if (!obj.trajectory_id) errors.push('missing trajectory_id');
  if (!obj.source_agent) errors.push('missing source_agent');
  if (!obj.source_model) errors.push('missing source_model');

  if (format === 'debug_trace') {
    if (obj.export_purpose !== 'debug_audit') errors.push('export_purpose must be debug_audit');
    if (!obj.policy_version) errors.push('missing policy_version');
    if ('loss_mask' in obj) errors.push('debug_trace must not include loss_mask');
    if (!Array.isArray(obj.messages)) errors.push('messages must be array');
    else {
      for (const m of obj.messages) {
        if ('trainable' in m || 'loss_mask_eligible' in m || 'is_model_output' in m) {
          errors.push('debug_trace messages must not include training mask fields');
          break;
        }
      }
    }
  } else if (format === 'full') {
    for (const k of ['session_id', 'task_id', 'agent_role', 'environment', 'tools', 'messages', 'outcome', 'metadata']) {
      if (!(k in obj)) errors.push(`missing ${k}`);
    }
    if (!Array.isArray(obj.messages)) errors.push('messages must be array');
    if (!obj.outcome || typeof obj.outcome.status !== 'string') errors.push('outcome.status missing');
  } else if (format === 'openai_messages') {
    if (!Array.isArray(obj.messages)) errors.push('messages must be array');
    if (!Array.isArray(obj.loss_mask) || obj.loss_mask.length !== (obj.messages ? obj.messages.length : -1)) {
      errors.push('loss_mask length mismatch');
    }
  } else if (format === 'assistant_turns') {
    if (!Array.isArray(obj.context_messages)) errors.push('context_messages must be array');
    if (!obj.target || obj.target.role !== 'assistant') errors.push('target must be assistant message');
    if (typeof obj.turn_index !== 'number') errors.push('turn_index must be number');
  } else if (format === 'gm_only') {
    if (!['gm', 'orchestrator'].includes(obj.agent_role)) errors.push('invalid gm_only agent_role');
    if (!Array.isArray(obj.messages) || !Array.isArray(obj.loss_mask)) errors.push('messages/loss_mask missing');
    if (!Array.isArray(obj.gm_decisions)) errors.push('gm_decisions must be array');
  } else if (format === 'worker_only') {
    if (!['worker', 'swarm_worker', 'solo'].includes(obj.agent_role)) errors.push('invalid worker_only agent_role');
    if (!Array.isArray(obj.messages) || !Array.isArray(obj.loss_mask)) errors.push('messages/loss_mask missing');
    if (!Array.isArray(obj.git_diff)) errors.push('git_diff must be array');
  }

  return { ok: errors.length === 0, errors };
}
