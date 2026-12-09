// Masked Trajectory Logging — Dataset Exporter & Pre-Export Audit (Sections 6, 9, 11).
// Supports 5 export formats:
//   1. full             — Full normalized Trajectory JSONL
//   2. openai_messages  — OpenAI-style Messages JSONL (with per-message `trainable` & `loss_mask`)
//   3. assistant_turns  — Assistant Turn-level SFT JSONL (context_messages + target)
//   4. gm_only          — GameMaster / Orchestrator dataset JSONL
//   5. worker_only      — Worker / Swarm / Solo execution dataset JSONL
// Target model Chat Template conversion is intentionally decoupled from collection/export.

import { auditTrajectory } from './masker.js';
import { SCHEMA_VERSION } from './normalizer.js';

export const EXPORT_FORMATS = ['full', 'openai_messages', 'assistant_turns', 'gm_only', 'worker_only'];
export const LICENSE_FILTERS = ['all', 'open_weights', 'permissive_code', 'exclude_restricted'];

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

export function matchesFilters(traj, filters = {}) {
  if (!traj || typeof traj !== 'object') return false;
  const f = filters || {};

  // Exclude incomplete (crash-recovered) trajectories unless explicitly included
  const compState = (traj.outcome && traj.outcome.completion_state) || 'complete';
  if (!f.includeIncomplete && compState === 'incomplete') return false;

  // Format-specific role filter
  if (f.format === 'gm_only' && !['gm', 'orchestrator'].includes(traj.agent_role)) return false;
  if (f.format === 'worker_only' && !['worker', 'swarm_worker', 'solo'].includes(traj.agent_role)) return false;

  // Agent filter
  const agents = toList(f.agent);
  if (agents.length && !agents.includes(String(traj.source_agent || ''))) return false;

  // Model filter (case-insensitive substring or exact match)
  if (f.model && typeof f.model === 'string' && f.model.trim()) {
    const q = f.model.trim().toLowerCase();
    if (!String(traj.source_model || '').toLowerCase().includes(q)) return false;
  }

  // Outcome filter
  const outcomes = toList(f.outcome);
  const st = (traj.outcome && traj.outcome.status) || 'unverified';
  if (outcomes.length && !outcomes.includes(st)) return false;

  // Verified only
  if (f.verifiedOnly && !(traj.outcome && traj.outcome.verified)) return false;

  // Thinking filter ('any' | 'yes' | 'no' | 'complete' | boolean)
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

  // Tool filter
  const tools = toList(f.tool);
  if (tools.length) {
    const used = trajectoryToolsUsed(traj);
    if (!tools.some((tName) => used.has(tName))) return false;
  }

  // Programming language filter
  const langs = toList(f.language).map((x) => x.toLowerCase());
  if (langs.length) {
    const tLangs = ((traj.environment && Array.isArray(traj.environment.languages)) ? traj.environment.languages : []).map((x) => String(x).toLowerCase());
    if (!langs.some((l) => tLangs.includes(l))) return false;
  }

  // Token length filter (against total tokens, or trainable if requested)
  const te = (traj.metadata && traj.metadata.token_estimates) || {};
  const tokens = Number(te.total) || Number(te.trainable) || 0;
  if (f.minTokens != null && f.minTokens !== '' && Number.isFinite(Number(f.minTokens))) {
    if (tokens < Number(f.minTokens)) return false;
  }
  if (f.maxTokens != null && f.maxTokens !== '' && Number.isFinite(Number(f.maxTokens))) {
    if (tokens > Number(f.maxTokens)) return false;
  }

  // Collection date range
  const createdMs = Date.parse((traj.metadata && traj.metadata.created_at) || '');
  if (f.fromDate && Number.isFinite(createdMs)) {
    const fromMs = Date.parse(String(f.fromDate));
    if (Number.isFinite(fromMs) && createdMs < fromMs) return false;
  }
  if (f.toDate && Number.isFinite(createdMs)) {
    let toStr = String(f.toDate).trim();
    // If YYYY-MM-DD date-only, include the entire day
    if (/^\d{4}-\d{2}-\d{2}$/.test(toStr)) toStr = `${toStr}T23:59:59.999Z`;
    const toMs = Date.parse(toStr);
    if (Number.isFinite(toMs) && createdMs > toMs) return false;
  }

  // Section 11: License / provider eligibility filter
  const lic = (traj.metadata && traj.metadata.license_eligibility) || {};
  const lf = f.licenseFilter || 'all';
  if (lf === 'open_weights') {
    if (lic.training_allowed !== 'open_weights') return false;
  } else if (lf === 'permissive_code') {
    if (!PERMISSIVE_LICENSES_RE.test(String(lic.code_license || ''))) return false;
  } else if (lf === 'exclude_restricted') {
    if (lic.training_allowed === 'commercial_restricted' || lic.redistribution_allowed === 'restricted') return false;
  }

  return true;
}

function toOpenAIMessage(m) {
  if (!m || typeof m !== 'object') return null;
  if (m.role === 'assistant') {
    const out = {
      role: 'assistant',
      content: m.content ?? null,
      reasoning_content: m.reasoning_content ?? null,
      reasoning_type: m.reasoning_type || 'unavailable',
      trainable: m.trainable !== false,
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
      trainable: false,
    };
  }
  return {
    role: m.role === 'system' ? 'system' : 'user',
    content: typeof m.content === 'string' ? m.content : String(m.content ?? ''),
    trainable: false,
  };
}

// Convert one trajectory into 0..N JSONL records for the chosen format
export function formatTrajectoryRecords(traj, format = 'full') {
  const fmt = EXPORT_FORMATS.includes(format) ? format : 'full';
  const rawMsgs = Array.isArray(traj.messages) ? traj.messages : [];
  const oaiMsgs = rawMsgs.map(toOpenAIMessage).filter(Boolean);
  const lossMask = oaiMsgs.map((m) => !!m.trainable);

  if (fmt === 'full') {
    return [traj];
  }

  if (fmt === 'openai_messages') {
    return [{
      schema_version: traj.schema_version || SCHEMA_VERSION,
      format: 'openai_messages',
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
      messages: oaiMsgs,
      loss_mask: lossMask,
      license_eligibility: (traj.metadata && traj.metadata.license_eligibility) || null,
    }];
  }

  if (fmt === 'assistant_turns') {
    const records = [];
    let turnIndex = 0;
    for (let i = 0; i < oaiMsgs.length; i++) {
      const m = oaiMsgs[i];
      if (m.role !== 'assistant' || !m.trainable) continue;
      records.push({
        schema_version: traj.schema_version || SCHEMA_VERSION,
        format: 'assistant_turns',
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
        context_messages: oaiMsgs.slice(0, i),
        target: m,
      });
    }
    return records;
  }

  if (fmt === 'gm_only') {
    if (!['gm', 'orchestrator'].includes(traj.agent_role)) return [];
    return [{
      schema_version: traj.schema_version || SCHEMA_VERSION,
      format: 'gm_only',
      trajectory_id: traj.trajectory_id,
      session_id: traj.session_id,
      task_id: traj.task_id,
      parent_task_id: traj.parent_task_id ?? null,
      agent_role: traj.agent_role,
      source_agent: traj.source_agent,
      source_model: traj.source_model,
      outcome: traj.outcome,
      tools: Array.isArray(traj.tools) ? traj.tools : [],
      messages: oaiMsgs,
      loss_mask: lossMask,
      gm_decisions: (traj.artifacts && traj.artifacts.gm_decisions) || [],
      inter_agent_messages: (traj.artifacts && traj.artifacts.inter_agent_messages) || [],
      task_dependencies: (traj.artifacts && traj.artifacts.task_dependencies) || [],
    }];
  }

  if (fmt === 'worker_only') {
    if (!['worker', 'swarm_worker', 'solo'].includes(traj.agent_role)) return [];
    return [{
      schema_version: traj.schema_version || SCHEMA_VERSION,
      format: 'worker_only',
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
      messages: oaiMsgs,
      loss_mask: lossMask,
      git_diff: (traj.artifacts && traj.artifacts.git_diff) || [],
      test_results: (traj.outcome && traj.outcome.test_results) || [],
      error_recoveries: (traj.outcome && traj.outcome.error_recoveries) || [],
    }];
  }

  return [traj];
}

// Pre-export review / audit check (Section 6 & 9)
export function reviewExport(trajectories, options = {}) {
  const format = EXPORT_FORMATS.includes(options.format) ? options.format : 'full';
  const filters = { ...(options.filters || options), format };
  const list = Array.isArray(trajectories) ? trajectories : [];

  const matched = list.filter((t) => matchesFilters(t, filters));
  const warnings = [];
  const byAgent = {};
  const byOutcome = {};
  const byLicense = {};
  let estimatedLines = 0;
  let estimatedTrainableTokens = 0;
  const samples = [];

  for (const t of matched) {
    const records = formatTrajectoryRecords(t, format);
    estimatedLines += records.length;
    if (samples.length < 3 && records.length > 0) {
      samples.push(records[0]);
    }

    const te = (t.metadata && t.metadata.token_estimates) || {};
    estimatedTrainableTokens += Number(te.trainable) || 0;

    const ag = t.source_agent || 'unknown';
    byAgent[ag] = (byAgent[ag] || 0) + 1;

    const oc = (t.outcome && t.outcome.status) || 'unverified';
    byOutcome[oc] = (byOutcome[oc] || 0) + 1;

    const lic = (t.metadata && t.metadata.license_eligibility && t.metadata.license_eligibility.training_allowed) || 'unknown';
    byLicense[lic] = (byLicense[lic] || 0) + 1;

    const audit = auditTrajectory(t);
    if (!audit.clean) {
      for (const w of audit.warnings) {
        if (warnings.length < 25) {
          warnings.push({ trajectory_id: t.trajectory_id, kind: w.kind, detail: w.detail });
        }
      }
    }
  }

  return {
    format,
    totalScanned: list.length,
    matchedCount: matched.length,
    estimatedLines,
    estimatedTrainableTokens,
    clean: warnings.length === 0,
    warningCount: warnings.length,
    warnings,
    breakdown: { byAgent, byOutcome, byLicense },
    samples,
  };
}

// Generate JSONL export payload
export function exportJsonl(trajectories, options = {}) {
  const format = EXPORT_FORMATS.includes(options.format) ? options.format : 'full';
  const filters = { ...(options.filters || options), format };
  const list = Array.isArray(trajectories) ? trajectories : [];
  const matched = list.filter((t) => matchesFilters(t, filters));

  const lines = [];
  for (const t of matched) {
    const records = formatTrajectoryRecords(t, format);
    for (const rec of records) {
      lines.push(JSON.stringify(rec));
    }
  }

  const date = new Date().toISOString().slice(0, 10);
  return {
    format,
    filename: `crunch-trajectories-${format}-${date}.jsonl`,
    trajectoryCount: matched.length,
    lineCount: lines.length,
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

  if (format === 'full') {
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
