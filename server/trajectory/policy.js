// Agent Trace Recorder — Provider Policy & Provenance Governance Engine.
// - Independently tracks: model_provider, execution_harness, api_provider, model_name,
//   model_license, code_license, collection_allowed, thinking_collection_allowed,
//   training_allowed, redistribution_allowed, policy_basis, policy_version, custom_agreement.
// - Fail-closed by default: unknown/unverified providers, local runtimes (ollama/local/vllm),
//   open-weights, MIT/OSS code, and mock agents default to training_allowed = false.
// - Commercial providers default to local masked debug collection allowed, training & redistribution restricted.
// - Explicit enterprise/custom agreements are loaded from DATA_DIR/trace-policy-overrides.json
//   (never a 1-click UI bypass) and re-evaluated dynamically at export time.

import fs from 'node:fs';
import path from 'node:path';

export const POLICY_VERSION = '2026-04-trace-v1';
export const OVERRIDES_FILENAME = 'trace-policy-overrides.json';

// Built-in default provider policies (all fail-closed for training & redistribution)
const BUILTIN_RULES = [
  {
    id: 'anthropic',
    label: 'Anthropic / Claude Code',
    matchProviders: ['anthropic', 'claude-code', 'claude'],
    model_provider: 'anthropic',
    model_license: 'commercial',
    collection_allowed: true,
    thinking_collection_allowed: true,
    training_allowed: false,
    training_status: 'restricted',
    redistribution_allowed: false,
    redistribution_status: 'restricted',
    policy_basis: 'Commercial provider default: local masked debug/audit trace of standard interface outputs is allowed; model training and redistribution are restricted unless authorized by a written agreement.',
  },
  {
    id: 'openai',
    label: 'OpenAI / Codex',
    matchProviders: ['openai', 'codex'],
    model_provider: 'openai',
    model_license: 'commercial',
    collection_allowed: true,
    thinking_collection_allowed: true,
    training_allowed: false,
    training_status: 'restricted',
    redistribution_allowed: false,
    redistribution_status: 'restricted',
    policy_basis: 'Commercial provider default: local masked debug/audit trace of standard interface outputs is allowed; model training and redistribution are restricted unless authorized by a written agreement.',
  },
  {
    id: 'google',
    label: 'Google / Gemini / Antigravity',
    matchProviders: ['google', 'gemini', 'antigravity'],
    model_provider: 'google',
    model_license: 'commercial',
    collection_allowed: true,
    thinking_collection_allowed: true,
    training_allowed: false,
    training_status: 'restricted',
    redistribution_allowed: false,
    redistribution_status: 'restricted',
    policy_basis: 'Commercial provider default: local masked debug/audit trace of standard interface outputs is allowed; model training and redistribution are restricted unless authorized by a written agreement.',
  },
  {
    id: 'xai',
    label: 'xAI / Grok',
    matchProviders: ['xai', 'grok'],
    model_provider: 'xai',
    model_license: 'commercial',
    collection_allowed: true,
    thinking_collection_allowed: true,
    training_allowed: false,
    training_status: 'restricted',
    redistribution_allowed: false,
    redistribution_status: 'restricted',
    policy_basis: 'Commercial provider default: local masked debug/audit trace of standard interface outputs is allowed; model training and redistribution are restricted unless authorized by a written agreement.',
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    matchProviders: ['deepseek'],
    model_provider: 'deepseek',
    model_license: 'commercial',
    collection_allowed: true,
    thinking_collection_allowed: true,
    training_allowed: false,
    training_status: 'restricted',
    redistribution_allowed: false,
    redistribution_status: 'restricted',
    policy_basis: 'Commercial API default: local masked debug/audit trace allowed; model training and redistribution restricted unless authorized by a written agreement.',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    matchProviders: ['openrouter'],
    model_provider: 'openrouter',
    model_license: 'commercial_aggregator',
    collection_allowed: true,
    thinking_collection_allowed: true,
    training_allowed: false,
    training_status: 'restricted',
    redistribution_allowed: false,
    redistribution_status: 'restricted',
    policy_basis: 'API aggregator default: downstream model terms vary; training and redistribution are restricted unless explicitly authorized.',
  },
  {
    id: 'local_runtime',
    label: 'Local Runtime (Ollama / vLLM / Local)',
    matchProviders: ['ollama', 'local', 'vllm'],
    model_provider: 'local_runtime',
    model_license: 'unverified_weights',
    collection_allowed: true,
    thinking_collection_allowed: true,
    training_allowed: false,
    training_status: 'unverified',
    redistribution_allowed: false,
    redistribution_status: 'unverified',
    policy_basis: 'Local/open-weights runtime: training and redistribution default to unverified (denied fail-closed). Running locally or using OSS code alone does not grant training rights.',
  },
  {
    id: 'mock',
    label: 'Mock Agent (Test / Demo)',
    matchProviders: ['mock'],
    model_provider: 'mock',
    model_license: 'synthetic_mock',
    collection_allowed: true,
    thinking_collection_allowed: true,
    training_allowed: false,
    training_status: 'restricted',
    redistribution_allowed: false,
    redistribution_status: 'restricted',
    policy_basis: 'Synthetic mock agent for testing and demos only; excluded from training exports by default.',
  },
  {
    id: 'crunch_server',
    label: 'CrunchServer / Partner / ACP / Custom',
    matchProviders: ['crunch-server', 'acp', 'custom', 'env', 'unknown'],
    model_provider: 'unknown',
    model_license: 'unknown',
    collection_allowed: true,
    thinking_collection_allowed: true,
    training_allowed: false,
    training_status: 'unverified',
    redistribution_allowed: false,
    redistribution_status: 'unverified',
    policy_basis: 'Unverified provider or partner model: training and redistribution are denied fail-closed until explicitly verified and authorized via policy override.',
  },
];

// Infer model_provider from model name when routed through generic/aggregator providers
function inferModelProvider(rawProvider, rawHarness, modelName) {
  const p = String(rawProvider || '').trim().toLowerCase();
  const h = String(rawHarness || '').trim().toLowerCase();
  const m = String(modelName || '').trim().toLowerCase();

  if (h === 'claude-code' || p === 'anthropic' || p === 'claude-code' || /^claude[-_/]|anthropic\//.test(m)) return 'anthropic';
  if (h === 'codex' || p === 'openai' || p === 'codex' || /^(?:gpt-|o1\b|o3\b|o4\b|chatgpt|openai\/)/.test(m)) return 'openai';
  if (h === 'gemini' || h === 'antigravity' || p === 'google' || p === 'gemini' || p === 'antigravity' || /^gemini[-_/]|google\//.test(m)) return 'google';
  if (h === 'grok' || p === 'xai' || p === 'grok' || /^grok[-_/]|x-?ai\//.test(m)) return 'xai';
  if (p === 'deepseek' || /^deepseek[-_/]/.test(m)) return 'deepseek';
  if (p === 'openrouter') return 'openrouter';
  if (p === 'ollama' || p === 'local' || p === 'vllm') return p;
  if (p === 'mock') return 'mock';
  if (p === 'crunch-server') return 'crunch-server';
  return p || h || 'unknown';
}

export function resolveRuntimeDescriptors({ model = null, source_agent = '', source_model = '', provider = '', execution_harness = '', api_provider = '' } = {}) {
  let harness = String(execution_harness || '').trim().toLowerCase();
  let apiProv = String(api_provider || '').trim().toLowerCase();
  let modelName = String(source_model || '').trim();
  let srcAgent = String(source_agent || '').trim().toLowerCase();

  if (model && typeof model === 'object') {
    if (model.provider === 'harness') {
      if (!harness) harness = String(model.harness || 'harness').toLowerCase();
      if (!apiProv) apiProv = harness;
      if (!srcAgent) srcAgent = harness;
      if (!modelName) modelName = String(model.model || model.id || 'unknown');
    } else if (model.relay) {
      if (!harness) harness = 'crunch-server';
      if (!apiProv) apiProv = 'crunch-server';
      if (!srcAgent) srcAgent = 'crunch-server';
      if (!modelName) modelName = String(model.model || model.id || 'unknown');
    } else if (model.provider === 'mock') {
      if (!harness) harness = 'mock';
      if (!apiProv) apiProv = 'mock';
      if (!srcAgent) srcAgent = 'mock';
      if (!modelName) modelName = String(model.model || model.id || 'mock-agent');
    } else {
      if (!harness) harness = 'crunch-loop';
      if (!apiProv) apiProv = String(model.provider || provider || 'unknown').toLowerCase();
      if (!srcAgent) srcAgent = apiProv;
      if (!modelName) modelName = String(model.model || model.id || 'unknown');
    }
  }

  // Strip provider prefix from model_name if present (e.g. "openai/gpt-5" -> apiProv="openai", modelName="gpt-5")
  const slashIdx = modelName.indexOf('/');
  if (slashIdx > 0) {
    const prefix = modelName.slice(0, slashIdx).toLowerCase();
    if (!apiProv) apiProv = prefix;
    if (!srcAgent) srcAgent = prefix;
    modelName = modelName.slice(slashIdx + 1) || modelName;
  }

  if (!apiProv) apiProv = String(provider || srcAgent || 'unknown').toLowerCase();
  if (!harness) {
    if (['claude-code', 'codex', 'gemini', 'antigravity', 'grok', 'acp', 'mock', 'crunch-server'].includes(srcAgent)) {
      harness = srcAgent;
    } else {
      harness = 'crunch-loop';
    }
  }
  const modelProvider = inferModelProvider(provider || apiProv, harness, modelName);

  return {
    model_provider: modelProvider,
    execution_harness: harness || 'unknown',
    api_provider: apiProv || 'unknown',
    model_name: modelName || 'unknown',
    source_agent: srcAgent || apiProv || 'unknown',
  };
}

export function detectCodeLicense(workspace) {
  if (!workspace || typeof workspace !== 'string') return 'unknown';
  try {
    const pkgPath = path.join(workspace, 'package.json');
    if (fs.existsSync(pkgPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      if (typeof pkg.license === 'string' && pkg.license.trim()) {
        return pkg.license.trim().slice(0, 64);
      }
    }
  } catch {
    /* ignore missing/unreadable package.json */
  }
  return 'unknown';
}

function findBuiltinRule(modelProvider, apiProvider, executionHarness) {
  const keys = [modelProvider, apiProvider, executionHarness].map((s) => String(s || '').toLowerCase());
  for (const k of keys) {
    if (!k) continue;
    const hit = BUILTIN_RULES.find((r) => r.matchProviders.includes(k));
    if (hit) return hit;
  }
  return BUILTIN_RULES[BUILTIN_RULES.length - 1];
}

// Validate custom_agreement required for any training_allowed / redistribution_allowed grant
export function normalizeCustomAgreement(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const agreement_ref = typeof raw.agreement_ref === 'string' ? raw.agreement_ref.trim() : '';
  const effective_date = typeof raw.effective_date === 'string' ? raw.effective_date.trim() : '';
  const granted_by = typeof raw.granted_by === 'string' ? raw.granted_by.trim() : '';
  const scope = typeof raw.scope === 'string' ? raw.scope.trim() : '';
  if (!agreement_ref || !effective_date || !granted_by || !scope) return null;
  return {
    agreement_ref: agreement_ref.slice(0, 120),
    effective_date: effective_date.slice(0, 40),
    granted_by: granted_by.slice(0, 120),
    scope: scope.slice(0, 120),
    ...(typeof raw.notes === 'string' && raw.notes.trim() ? { notes: raw.notes.trim().slice(0, 300) } : {}),
  };
}

function matchPattern(pattern, value) {
  if (pattern == null || pattern === '' || pattern === '*') return true;
  const p = String(pattern).trim().toLowerCase();
  const v = String(value || '').trim().toLowerCase();
  if (p === '*') return true;
  if (p.endsWith('*')) return v.startsWith(p.slice(0, -1));
  if (p.startsWith('*')) return v.endsWith(p.slice(1));
  return v === p;
}

function overrideMatches(rule, desc) {
  if (!rule || typeof rule !== 'object') return false;
  const m = rule.match && typeof rule.match === 'object' ? rule.match : null;
  if (!m) return false;
  const keys = ['model_provider', 'execution_harness', 'api_provider', 'model_name', 'source_agent'];
  const specified = keys.filter((k) => m[k] != null && m[k] !== '');
  if (!specified.length) return false;
  return specified.every((k) => matchPattern(m[k], desc[k]));
}

// Read explicit override manifest from DATA_DIR/trace-policy-overrides.json
export function loadPolicyOverrides(dataDir) {
  const file = dataDir ? path.join(path.resolve(dataDir), OVERRIDES_FILENAME) : '';
  if (!file || !fs.existsSync(file)) {
    return { path: file, loaded: false, valid: true, count: 0, error: null, overrides: [] };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.overrides)) {
      return { path: file, loaded: true, valid: false, count: 0, error: 'Invalid manifest: "overrides" array required', overrides: [] };
    }
    const overrides = raw.overrides.filter((o) => o && typeof o === 'object');
    return { path: file, loaded: true, valid: true, count: overrides.length, error: null, overrides };
  } catch (err) {
    return { path: file, loaded: true, valid: false, count: 0, error: err && err.message ? err.message : String(err), overrides: [] };
  }
}

// Evaluate effective policy for a single model/provider/harness
export function evaluateProviderPolicy({
  model = null,
  source_agent = '',
  source_model = '',
  provider = '',
  execution_harness = '',
  api_provider = '',
  workspace = '',
  code_license = '',
  dataDir = '',
  overrides = null,
} = {}) {
  const desc = resolveRuntimeDescriptors({ model, source_agent, source_model, provider, execution_harness, api_provider });
  const base = findBuiltinRule(desc.model_provider, desc.api_provider, desc.execution_harness);
  const detectedCodeLicense = code_license && code_license !== 'unknown' ? String(code_license) : detectCodeLicense(workspace);

  const result = {
    policy_version: POLICY_VERSION,
    model_provider: desc.model_provider,
    execution_harness: desc.execution_harness,
    api_provider: desc.api_provider,
    model_name: desc.model_name,
    model_license: base.model_license,
    code_license: detectedCodeLicense,
    collection_allowed: base.collection_allowed,
    thinking_collection_allowed: base.thinking_collection_allowed,
    training_allowed: false, // fail-closed default
    training_status: base.training_status,
    redistribution_allowed: false, // fail-closed default
    redistribution_status: base.redistribution_status,
    policy_basis: base.policy_basis,
    custom_agreement: null,
  };

  const overrideList = Array.isArray(overrides)
    ? overrides
    : dataDir
      ? loadPolicyOverrides(dataDir).overrides
      : [];

  for (const rule of overrideList) {
    if (!overrideMatches(rule, desc)) continue;

    // Restrictive overrides always apply (fail-closed)
    if (rule.collection_allowed === false) {
      result.collection_allowed = false;
      result.thinking_collection_allowed = false;
      result.training_allowed = false;
      result.training_status = 'restricted';
      result.policy_basis = typeof rule.policy_basis === 'string' && rule.policy_basis.trim()
        ? rule.policy_basis.trim()
        : 'Collection disabled by trace-policy-overrides.json.';
    } else if (rule.collection_allowed === true) {
      result.collection_allowed = true;
    }

    if (rule.thinking_collection_allowed === false) {
      result.thinking_collection_allowed = false;
      if (typeof rule.policy_basis === 'string' && rule.policy_basis.trim()) {
        result.policy_basis = rule.policy_basis.trim();
      }
    } else if (rule.thinking_collection_allowed === true && result.collection_allowed) {
      result.thinking_collection_allowed = true;
    }

    if (typeof rule.model_license === 'string' && rule.model_license.trim()) {
      result.model_license = rule.model_license.trim().slice(0, 80);
    }

    const agreement = normalizeCustomAgreement(rule.custom_agreement);

    if (rule.training_allowed === false) {
      result.training_allowed = false;
      result.training_status = 'restricted';
      if (typeof rule.policy_basis === 'string' && rule.policy_basis.trim()) {
        result.policy_basis = rule.policy_basis.trim();
      }
    } else if (rule.training_allowed === true) {
      // Granting training rights REQUIRES a complete custom_agreement (fail-closed!)
      if (agreement && result.collection_allowed) {
        result.training_allowed = true;
        result.training_status = 'allowed';
        result.custom_agreement = agreement;
        result.policy_basis = typeof rule.policy_basis === 'string' && rule.policy_basis.trim()
          ? `${rule.policy_basis.trim()} (agreement: ${agreement.agreement_ref})`
          : `Authorized by custom agreement ${agreement.agreement_ref} (${agreement.granted_by}, effective ${agreement.effective_date}).`;
      } else {
        result.training_allowed = false;
        result.training_status = 'unverified';
        result.policy_basis = 'Override attempted to allow training without a complete custom_agreement (agreement_ref, effective_date, granted_by, scope); denied fail-closed.';
      }
    }

    if (rule.redistribution_allowed === false) {
      result.redistribution_allowed = false;
      result.redistribution_status = 'restricted';
    } else if (rule.redistribution_allowed === true) {
      if (agreement && result.collection_allowed) {
        result.redistribution_allowed = true;
        result.redistribution_status = 'allowed';
        result.custom_agreement = agreement;
      } else {
        result.redistribution_allowed = false;
        result.redistribution_status = 'unverified';
      }
    }
  }

  return result;
}

// Re-evaluate a stored trajectory (schema 2.0.0 or legacy 1.0.0) against current policy + overrides.
// Enforces strict mixed-model / derived-data contamination rules and legacy 1.0.0 unverified handling.
export function evaluateTrajectoryPolicy(traj, { dataDir = '', overrides = null } = {}) {
  const overrideList = Array.isArray(overrides)
    ? overrides
    : dataDir
      ? loadPolicyOverrides(dataDir).overrides
      : [];

  const meta = (traj && traj.metadata) || {};
  const storedPolicy = meta.policy && typeof meta.policy === 'object' ? meta.policy : null;
  const storedLic = meta.license_eligibility && typeof meta.license_eligibility === 'object' ? meta.license_eligibility : null;
  const storedProv = meta.provenance && typeof meta.provenance === 'object' ? meta.provenance : null;

  const isLegacySchema = !traj || !traj.schema_version || String(traj.schema_version).startsWith('1.');

  // 1. Re-evaluate primary model against latest policy + overrides
  const primary = evaluateProviderPolicy({
    source_agent: traj && traj.source_agent,
    source_model: traj && traj.source_model,
    provider: (storedPolicy && storedPolicy.api_provider) || meta.provider || '',
    execution_harness: (storedPolicy && storedPolicy.execution_harness) || '',
    api_provider: (storedPolicy && storedPolicy.api_provider) || meta.provider || '',
    code_license: (storedPolicy && storedPolicy.code_license) || (storedLic && storedLic.code_license) || 'unknown',
    overrides: overrideList,
  });

  // 2. Collect all participating / upstream / message-origin models for strict contamination check
  const participants = [];
  let hasRestrictedParticipant = false;
  let hasUnverifiedParticipant = false;
  let hasDerivedRestricted = false;
  let hasMixedModels = false;

  const seenKeys = new Set();
  const addParticipant = (p, roleFallback = 'participant') => {
    if (!p || typeof p !== 'object') return;
    const role = String(p.role || roleFallback);
    if (['user', 'system', 'environment', 'tool'].includes(role) && !p.model && !p.provider) return;
    const key = `${role}|${p.provider || ''}|${p.harness || ''}|${p.model || ''}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);

    const pPol = evaluateProviderPolicy({
      source_agent: p.harness || p.provider || '',
      source_model: p.model || '',
      provider: p.provider || '',
      execution_harness: p.harness || '',
      api_provider: p.api_provider || p.provider || '',
      overrides: overrideList,
    });
    if (pPol.model_provider !== primary.model_provider || pPol.model_name !== primary.model_name) {
      hasMixedModels = true;
    }
    if (!pPol.training_allowed) {
      if (pPol.training_status === 'restricted') hasRestrictedParticipant = true;
      else hasUnverifiedParticipant = true;
    }
    if (p.derived_from_restricted) hasDerivedRestricted = true;
    participants.push({
      role,
      model_provider: pPol.model_provider,
      execution_harness: pPol.execution_harness,
      model_name: pPol.model_name,
      training_allowed: pPol.training_allowed,
      training_status: pPol.training_status,
      collection_allowed: pPol.collection_allowed,
    });
  };

  // Primary participant
  addParticipant({
    role: (traj && traj.agent_role) || 'solo',
    provider: primary.api_provider,
    harness: primary.execution_harness,
    model: primary.model_name,
  });

  if (storedProv && Array.isArray(storedProv.participants)) {
    for (const p of storedProv.participants) addParticipant(p);
  }

  // Inspect message origins and artifact origins for any restricted / derived / unknown model
  for (const m of Array.isArray(traj && traj.messages) ? traj.messages : []) {
    if (!m || !m.origin || typeof m.origin !== 'object') continue;
    if (m.origin.derived_from_restricted) hasDerivedRestricted = true;
    if (m.origin.provider && !['user', 'environment', 'system'].includes(m.origin.provider)) {
      addParticipant(m.origin, m.role || 'assistant');
    }
  }
  const artifacts = (traj && traj.artifacts) || {};
  for (const listKey of ['git_diff', 'gm_decisions', 'inter_agent_messages']) {
    for (const item of Array.isArray(artifacts[listKey]) ? artifacts[listKey] : []) {
      if (!item || !item.origin || typeof item.origin !== 'object') continue;
      if (item.origin.derived_from_restricted) hasDerivedRestricted = true;
      if (item.origin.provider && !['user', 'environment', 'system'].includes(item.origin.provider)) {
        addParticipant(item.origin, listKey);
      }
    }
  }

  if (storedProv && storedProv.has_restricted_upstream) hasDerivedRestricted = true;

  // 3. Determine final provenance & effective training eligibility (fail-closed!)
  let provenance_status = 'verified';
  let provenance_reason = 'Single verified model provenance with valid agreement.';
  let effectiveTrainingAllowed = primary.training_allowed;
  let effectiveTrainingStatus = primary.training_status;
  let effectiveBasis = primary.policy_basis;

  const missingProvenance = isLegacySchema && !storedProv;

  if (hasDerivedRestricted || (hasMixedModels && (hasRestrictedParticipant || hasUnverifiedParticipant))) {
    provenance_status = 'mixed_restricted';
    provenance_reason = 'Trajectory contains or derives from restricted or unverified model output (mixed GM/Worker/Swarm or upstream model); excluded from training.';
    effectiveTrainingAllowed = false;
    effectiveTrainingStatus = 'restricted';
    effectiveBasis = provenance_reason;
  } else if (traj && traj.parent_task_id && missingProvenance) {
    // Legacy child trajectory whose upstream parent model is unknown -> fail-closed
    provenance_status = 'unverified';
    provenance_reason = 'Legacy 1.0.0 child trajectory lacks upstream parent provenance; treated as unverified.';
    effectiveTrainingAllowed = false;
    effectiveTrainingStatus = 'unverified';
    effectiveBasis = provenance_reason;
  } else if (missingProvenance && !primary.training_allowed) {
    provenance_status = 'unverified';
    provenance_reason = 'Legacy 1.0.0 trajectory lacks provenance and policy metadata; treated as unverified.';
    effectiveTrainingAllowed = false;
    effectiveTrainingStatus = 'unverified';
    effectiveBasis = provenance_reason;
  } else if (missingProvenance && primary.training_allowed) {
    // Legacy 1.0.0 solo trajectory explicitly authorized by current policy override at export time
    provenance_status = 'verified';
    provenance_reason = `Legacy 1.0.0 trajectory re-evaluated and authorized under current policy override (${primary.custom_agreement.agreement_ref}).`;
  } else if (!primary.training_allowed) {
    provenance_status = primary.training_status === 'restricted' ? 'restricted' : 'unverified';
    provenance_reason = primary.policy_basis;
  }

  return {
    policy: {
      ...primary,
      training_allowed: effectiveTrainingAllowed,
      training_status: effectiveTrainingStatus,
      policy_basis: effectiveBasis,
    },
    provenance: {
      status: provenance_status,
      has_mixed_models: hasMixedModels,
      has_restricted_upstream: hasDerivedRestricted || hasRestrictedParticipant,
      is_legacy_schema: isLegacySchema,
      participants,
      parent_task_id: (traj && traj.parent_task_id) ?? null,
      reason: provenance_reason,
    },
  };
}

// Read-only overview of all provider policies + override file status for OPTIONS → TRACE
export function getPolicyOverview({ dataDir = '' } = {}) {
  const ov = loadPolicyOverrides(dataDir);
  const providers = BUILTIN_RULES.map((r) => {
    const sampleProvider = r.matchProviders[0];
    const eff = evaluateProviderPolicy({
      provider: sampleProvider,
      source_agent: sampleProvider,
      overrides: ov.overrides,
    });
    return {
      id: r.id,
      label: r.label,
      model_provider: eff.model_provider,
      model_license: eff.model_license,
      collection_allowed: eff.collection_allowed,
      thinking_collection_allowed: eff.thinking_collection_allowed,
      training_allowed: eff.training_allowed,
      training_status: eff.training_status,
      redistribution_allowed: eff.redistribution_allowed,
      redistribution_status: eff.redistribution_status,
      policy_basis: eff.policy_basis,
      custom_agreement: eff.custom_agreement,
    };
  });

  return {
    policy_version: POLICY_VERSION,
    overrides_file: ov.path,
    overrides_loaded: ov.loaded,
    overrides_valid: ov.valid,
    overrides_count: ov.count,
    overrides_error: ov.error,
    providers,
  };
}
