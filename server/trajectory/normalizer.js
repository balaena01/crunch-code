// Agent Trace Recorder — Common Schema Normalizer (schema_version 2.0.0; legacy 1.0.0 compatible).
// - Separates technical model-output / loss-mask eligibility (`loss_mask_eligible`, `is_model_output`)
//   from legal training eligibility (`metadata.policy.training_allowed`).
// - Tracks per-message, tool-result, GM-decision, inter-agent, and git-diff provenance (`origin`),
//   including upstream / mixed-model contamination flags (`derived_from_restricted`).
// - Never attaches misleading `trainable: true` to normalized records; legacy 1.0.0 readers remain supported.

import crypto from 'node:crypto';
import path from 'node:path';
import { toolDiff } from '../diffs.js';
import { estimateTokens, contentText } from '../tokens.js';
import { isSensitiveFilePath, EXCLUDED_FILE_PLACEHOLDER } from './masker.js';
import { evaluateProviderPolicy, resolveRuntimeDescriptors } from './policy.js';

export const SCHEMA_VERSION = '2.0.0';
// Version of how the earlier conversation is stored in `messages` (context assistant / tool kept, never trainable).
// Traces without it (history_format absent) lost their earlier assistant / tool messages.
export const HISTORY_FORMAT = 2;
export const LEGACY_SCHEMA_VERSIONS = ['1.0.0'];

export const REASONING_TYPES = ['complete', 'summarized', 'unavailable'];
export const OUTCOME_STATUSES = ['success', 'partial_success', 'failed', 'interrupted', 'unverified'];
export const AGENT_ROLES = ['solo', 'gm', 'worker', 'orchestrator', 'swarm_worker'];

// ── Test command detection ──────────────────────────────────────────────
const TEST_CMD_RE = /\b(?:npm\s+test|npm\s+run\s+test|pnpm\s+test|yarn\s+test|bun\s+test|pytest|python(?:3)?\s+-m\s+(?:pytest|unittest)|cargo\s+test|go\s+test|vitest|jest|mocha|rspec|phpunit|mvn\s+test|gradle\s+test|dotnet\s+test|node\s+(?:--test|scripts\/(?:check|i18n-check|secrets-check|server-test|trajectory-test|links-check|[\w-]+-test)\.(?:m?js)))\b/i;

const EXT_TO_LANG = {
  '.js': 'javascript',
  '.mjs': 'javascript',
  '.cjs': 'javascript',
  '.jsx': 'javascript',
  '.ts': 'typescript',
  '.tsx': 'typescript',
  '.py': 'python',
  '.rs': 'rust',
  '.go': 'go',
  '.java': 'java',
  '.kt': 'kotlin',
  '.c': 'c',
  '.h': 'c',
  '.cpp': 'cpp',
  '.cc': 'cpp',
  '.hpp': 'cpp',
  '.cs': 'csharp',
  '.rb': 'ruby',
  '.php': 'php',
  '.swift': 'swift',
  '.lean': 'lean4',
  '.sh': 'shell',
  '.bash': 'shell',
  '.ps1': 'powershell',
  '.sql': 'sql',
  '.html': 'html',
  '.css': 'css',
};

const GM_DECISION_TOOLS = new Set([
  'start_session',
  'send_to_session',
  'create_session',
  'stop_session',
  'assign_task',
  'create_task',
  'update_task',
  'start_raid',
  'start_swarm',
  'review_session',
  'notify_user',
  'swarm_post',
  'swarm_claim',
  'swarm_create_task',
  'swarm_complete_task',
]);

const INTER_AGENT_TOOLS = new Set([
  'send_to_session',
  'start_session',
  'read_session',
  'swarm_post',
  'swarm_read',
  'swarm_message',
  'send_message',
]);

export function makeTrajectoryId() {
  return `traj_${Date.now().toString(36)}_${crypto.randomBytes(5).toString('hex')}`;
}

export function projectKeyOf(workspace) {
  if (!workspace || typeof workspace !== 'string') return 'proj_unknown';
  const norm = path.resolve(workspace).toLowerCase();
  return `proj_${crypto.createHash('sha256').update(norm).digest('hex').slice(0, 12)}`;
}

// Infer canonical source_agent & provider metadata from Crunch Code model/harness info
export function resolveAgentIdentity({ model = null, sourceAgent = '', sourceModel = '' } = {}) {
  const desc = resolveRuntimeDescriptors({ model, source_agent: sourceAgent, source_model: sourceModel });
  let modelStr = String(sourceModel || '').trim();
  if (!modelStr && model && typeof model === 'object') {
    const p = model.provider === 'harness' ? model.harness : model.provider;
    modelStr = [p, model.model || model.id].filter(Boolean).join('/');
  }
  if (!modelStr) {
    modelStr = desc.api_provider && desc.model_name && desc.model_name !== 'unknown'
      ? `${desc.api_provider}/${desc.model_name}`
      : desc.model_name || 'unknown';
  }
  return {
    source_agent: desc.source_agent,
    source_model: modelStr,
    provider: desc.api_provider,
    model_provider: desc.model_provider,
    execution_harness: desc.execution_harness,
    api_provider: desc.api_provider,
    model_name: desc.model_name,
  };
}

// Backward-compatible wrapper backed by server/trajectory/policy.js (fail-closed!)
export function resolveLicenseEligibility({ provider = '', workspace = '', model = null, source_agent = '', source_model = '', dataDir = '', overrides = null } = {}) {
  const pol = evaluateProviderPolicy({ model, source_agent, source_model, provider, workspace, dataDir, overrides });
  return {
    provider: pol.model_provider,
    model_provider: pol.model_provider,
    execution_harness: pol.execution_harness,
    api_provider: pol.api_provider,
    model_name: pol.model_name,
    model_license: pol.model_license,
    code_license: pol.code_license,
    collection_allowed: pol.collection_allowed,
    thinking_collection_allowed: pol.thinking_collection_allowed,
    training_allowed: pol.training_allowed ? 'allowed' : pol.training_status,
    training_allowed_bool: pol.training_allowed,
    redistribution_allowed: pol.redistribution_allowed ? 'allowed' : pol.redistribution_status,
    policy_version: pol.policy_version,
    policy_basis: pol.policy_basis,
    custom_agreement: pol.custom_agreement,
    notes: pol.policy_basis,
  };
}

function safeParseArgs(args) {
  if (args && typeof args === 'object') return args;
  if (typeof args !== 'string') return null;
  try {
    return JSON.parse(args);
  } catch {
    return null;
  }
}

function extractPathFromArgs(argsObj) {
  if (!argsObj || typeof argsObj !== 'object') return '';
  for (const k of ['file_path', 'path', 'notebook_path', 'target', 'file', 'cwd']) {
    if (typeof argsObj[k] === 'string' && argsObj[k].trim()) return argsObj[k].trim();
  }
  return '';
}

function extractCommandFromArgs(argsObj) {
  if (!argsObj || typeof argsObj !== 'object') return '';
  for (const k of ['command', 'cmd', 'script']) {
    if (typeof argsObj[k] === 'string' && argsObj[k].trim()) return argsObj[k].trim();
  }
  if (Array.isArray(argsObj.jobs)) {
    return argsObj.jobs.map((j) => (j && typeof j.cmd === 'string' ? j.cmd : '')).filter(Boolean).join(' && ');
  }
  return '';
}

const TOOL_DESCRIPTION_MAX = 2000;

function normalizeToolDefs(rawTools) {
  if (!Array.isArray(rawTools)) return [];
  const out = [];
  const seen = new Set();
  for (const def of rawTools) {
    if (!def || typeof def !== 'object') continue;
    const fn = def.function && typeof def.function === 'object' ? def.function : def;
    const name = typeof fn.name === 'string' ? fn.name.trim() : '';
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push({
      type: 'function',
      function: {
        name,
        description: typeof fn.description === 'string' ? fn.description.slice(0, TOOL_DESCRIPTION_MAX) : '',
        parameters: fn.parameters && typeof fn.parameters === 'object' ? fn.parameters : { type: 'object', properties: {} },
      },
    });
  }
  return out;
}

function detectLanguages(filePaths) {
  const langs = new Set();
  for (const fp of filePaths) {
    if (!fp || typeof fp !== 'string') continue;
    const ext = path.extname(fp).toLowerCase();
    if (EXT_TO_LANG[ext]) langs.add(EXT_TO_LANG[ext]);
  }
  return [...langs].sort();
}

function buildProvenance({ agentRole, primaryPolicy, participants = [], parentTaskId = null, dataDir = '', overrides = null }) {
  const list = [];
  const seen = new Set();
  let hasMixedModels = false;
  let hasRestrictedUpstream = false;
  let hasUnverifiedUpstream = false;

  const pushParticipant = (entry) => {
    if (!entry || typeof entry !== 'object') return;
    const role = String(entry.role || 'participant');
    const pol = entry._policy || evaluateProviderPolicy({
      model: entry.model && typeof entry.model === 'object' ? entry.model : null,
      source_agent: entry.source_agent || entry.harness || entry.provider || '',
      source_model: typeof entry.model === 'string' ? entry.model : (entry.source_model || entry.model_name || ''),
      provider: entry.provider || entry.api_provider || '',
      execution_harness: entry.execution_harness || entry.harness || '',
      api_provider: entry.api_provider || entry.provider || '',
      dataDir,
      overrides,
    });
    const key = `${role}|${pol.model_provider}|${pol.execution_harness}|${pol.model_name}`;
    if (seen.has(key)) return;
    seen.add(key);

    const isDifferent = pol.model_provider !== primaryPolicy.model_provider || pol.model_name !== primaryPolicy.model_name;
    if (isDifferent) hasMixedModels = true;
    if (role !== agentRole || isDifferent) {
      if (!pol.training_allowed) {
        if (pol.training_status === 'restricted') hasRestrictedUpstream = true;
        else hasUnverifiedUpstream = true;
      }
    }
    if (entry.derived_from_restricted) hasRestrictedUpstream = true;

    list.push({
      role,
      provider: pol.api_provider,
      model_provider: pol.model_provider,
      harness: pol.execution_harness,
      model: pol.model_name,
      training_allowed: pol.training_allowed,
      training_status: pol.training_status,
      collection_allowed: pol.collection_allowed,
    });
  };

  pushParticipant({ role: agentRole, _policy: primaryPolicy });
  for (const p of Array.isArray(participants) ? participants : []) {
    pushParticipant(p);
  }

  let status = 'verified';
  let reason = 'Single verified model provenance.';
  if (hasRestrictedUpstream || (hasMixedModels && (hasUnverifiedUpstream || !primaryPolicy.training_allowed))) {
    status = 'mixed_restricted';
    reason = 'Mixed or upstream restricted/unverified model participation detected; excluded from training exports.';
  } else if (!primaryPolicy.training_allowed) {
    status = primaryPolicy.training_status === 'restricted' ? 'restricted' : 'unverified';
    reason = primaryPolicy.policy_basis;
  }

  return {
    status,
    has_mixed_models: hasMixedModels,
    has_restricted_upstream: hasRestrictedUpstream || !primaryPolicy.training_allowed,
    participants: list,
    parent_task_id: parentTaskId ?? null,
    reason,
  };
}

// Prior conversation → context messages (see buildMessagesFromEvents step 2).
//  - keeps system / user / assistant / tool in the original order
//  - assistant / tool context is never trainable (loss_mask_eligible / is_model_output false)
//  - tool_calls ↔ tool results are paired by tool_call_id: a call without a result and a result without a call
//    are dropped, so the history is a valid OpenAI-style conversation
//  - an id that is also used by this turn's own events is renamed (context ids only), so ids stay unique
//  - the result of a call on a sensitive file (key files, .env …) is replaced by the placeholder, as for live calls
//  - the same user text repeated back to back (a lost assistant between them) is kept once
function buildContextMessages(inputMessages, events, { include, dataDirs, makeInputOrigin, makeAssistantOrigin, makeToolOrigin, sensitiveCallIds }) {
  if (!Array.isArray(inputMessages) || !inputMessages.length) return [];
  const liveIds = new Set();
  for (const ev of Array.isArray(events) ? events : []) {
    if (ev && ev.type === 'tool.call' && typeof ev.id === 'string' && ev.id.trim()) liveIds.add(ev.id.trim());
  }
  const rename = new Map();
  const idOf = (raw) => {
    const id = String(raw || '').trim();
    if (!id || !liveIds.has(id)) return id;
    if (!rename.has(id)) rename.set(id, `ctx_${rename.size + 1}_${id}`);
    return rename.get(id);
  };
  const out = [];
  for (const m of inputMessages) {
    if (!m || typeof m !== 'object') continue;
    const role = m.role;
    const text = contentText(m.content);
    if (role === 'system') {
      if (include.systemPrompt && text.trim()) {
        out.push({ role: 'system', content: text, loss_mask_eligible: false, is_model_output: false, origin: makeInputOrigin('system', m.origin) });
      }
    } else if (role === 'user') {
      if (include.userPrompt && text.trim()) {
        const prev = out[out.length - 1];
        if (prev && prev.role === 'user' && prev.content === text) continue;
        out.push({ role: 'user', content: text, loss_mask_eligible: false, is_model_output: false, origin: makeInputOrigin(m._kind === 'orch' ? 'orchestrator' : 'user', m.origin) });
      }
    } else if (role === 'assistant') {
      const rc = typeof m.reasoning_content === 'string' && m.reasoning_content.length ? m.reasoning_content : null;
      const rtype = REASONING_TYPES.includes(m.reasoning_type) ? m.reasoning_type : rc ? 'complete' : 'unavailable';
      const calls = include.toolCalls && Array.isArray(m.tool_calls)
        ? m.tool_calls.filter((c) => c && typeof c === 'object' && c.function && typeof c.function === 'object').map((c) => ({ ...c, id: idOf(c.id) }))
        : [];
      out.push({
        role: 'assistant',
        reasoning_content: include.thinking ? rc : null,
        reasoning_type: include.thinking ? rtype : 'unavailable',
        content: include.assistantMessage ? (text || null) : null,
        tool_calls: calls,
        loss_mask_eligible: false,
        is_model_output: false,
        origin: m.origin && typeof m.origin === 'object' ? m.origin : makeAssistantOrigin(),
      });
    } else if (role === 'tool') {
      if (include.toolResults) {
        out.push({
          role: 'tool',
          tool_call_id: idOf(m.tool_call_id),
          name: String(m.name || ''),
          content: text,
          ok: m.ok !== false,
          duration_ms: typeof m.duration_ms === 'number' ? m.duration_ms : null,
          loss_mask_eligible: false,
          is_model_output: false,
          origin: m.origin && typeof m.origin === 'object' ? m.origin : makeToolOrigin(),
        });
      }
    }
  }

  // sensitive files: hide what a call on a key / secret file wrote or returned
  const sensitive = new Set();
  for (const a of out) {
    if (a.role !== 'assistant') continue;
    for (const c of a.tool_calls) {
      const argsObj = safeParseArgs(c.function.arguments);
      if (!argsObj || !isSensitiveFilePath(extractPathFromArgs(argsObj), dataDirs)) continue;
      sensitive.add(c.id);
      sensitiveCallIds.add(c.id);
      const redacted = { ...argsObj };
      for (const k of ['content', 'new_string', 'old_string', 'newText', 'oldText', 'new_source', 'edits']) {
        if (k in redacted) redacted[k] = EXCLUDED_FILE_PLACEHOLDER;
      }
      c.function = { ...c.function, arguments: JSON.stringify(redacted) };
    }
  }

  // pairing: keep only the calls that have a result right after them, and only the results of kept calls
  const resultIds = new Set(out.filter((x) => x.role === 'tool' && x.tool_call_id).map((x) => x.tool_call_id));
  const keptCalls = new Set();
  for (const a of out) {
    if (a.role !== 'assistant') continue;
    a.tool_calls = a.tool_calls.filter((c) => {
      if (!c.id || !resultIds.has(c.id) || keptCalls.has(c.id)) return false;
      keptCalls.add(c.id);
      return true;
    });
  }
  const seenResult = new Set();
  const paired = out.filter((x) => {
    if (x.role !== 'tool') return true;
    if (!keptCalls.has(x.tool_call_id) || seenResult.has(x.tool_call_id)) return false;
    seenResult.add(x.tool_call_id);
    return true;
  });
  for (const x of paired) {
    if (x.role === 'tool' && sensitive.has(x.tool_call_id)) x.content = EXCLUDED_FILE_PLACEHOLDER;
  }
  // an assistant message left with nothing in it (its calls were dropped, no words) goes too
  return paired.filter((x) => !(x.role === 'assistant' && !x.content && !x.reasoning_content && !x.tool_calls.length));
}

// Reconstruct normalized messages from Crunch Code turn input + event stream.
// Strictly preserves:
//  - reasoning_type ('complete' | 'summarized' | 'unavailable') — NEVER fabricates thinking!
//  - unique tool_call_id matching & parallel tool call ordering
//  - sensitive file content exclusion (server/keyfiles.js + secret filename rules)
//  - technical `loss_mask_eligible` / `is_model_output` separated from legal training permission
//  - per-message & artifact `origin` provenance
export function buildMessagesFromEvents({
  systemPrompt = '',
  inputMessages = [],
  events = [],
  dataDirs = [],
  targets = {},
  agentRole = 'solo',
  primaryPolicy = null,
  hasRestrictedUpstream = false,
} = {}) {
  const include = {
    systemPrompt: targets.systemPrompt !== false,
    userPrompt: targets.userPrompt !== false,
    thinking: targets.thinking !== false && (!primaryPolicy || primaryPolicy.thinking_collection_allowed !== false),
    assistantMessage: targets.assistantMessage !== false,
    toolCalls: targets.toolCalls !== false,
    toolResults: targets.toolResults !== false,
  };

  const derivedRestricted = !!hasRestrictedUpstream || !!(primaryPolicy && !primaryPolicy.training_allowed);

  const makeAssistantOrigin = () => ({
    role: agentRole,
    provider: primaryPolicy ? primaryPolicy.model_provider : 'unknown',
    harness: primaryPolicy ? primaryPolicy.execution_harness : 'unknown',
    model: primaryPolicy ? primaryPolicy.model_name : 'unknown',
    derived_from_restricted: derivedRestricted,
  });

  const makeInputOrigin = (role, rawOrigin = null) => {
    if (rawOrigin && typeof rawOrigin === 'object') {
      return {
        role: String(rawOrigin.role || role),
        provider: String(rawOrigin.provider || role),
        harness: String(rawOrigin.harness || 'none'),
        model: String(rawOrigin.model || ''),
        derived_from_restricted: !!(rawOrigin.derived_from_restricted || hasRestrictedUpstream),
      };
    }
    return {
      role,
      provider: role === 'user' ? 'user' : 'environment',
      harness: 'none',
      model: '',
      derived_from_restricted: !!hasRestrictedUpstream,
    };
  };

  const makeToolOrigin = () => ({
    role: 'tool',
    provider: 'environment',
    harness: primaryPolicy ? primaryPolicy.execution_harness : 'none',
    model: '',
    derived_from_restricted: derivedRestricted,
  });

  const messages = [];
  const callById = new Map();
  const sensitiveCallIds = new Set();
  const touchedFiles = [];
  const testResults = [];
  const errorRecoveries = [];
  const gmDecisions = [];
  const interAgentMessages = [];
  const pendingErrors = [];

  // 1. System prompt
  if (include.systemPrompt && typeof systemPrompt === 'string' && systemPrompt.trim()) {
    messages.push({
      role: 'system',
      content: systemPrompt,
      loss_mask_eligible: false,
      is_model_output: false,
      origin: makeInputOrigin('system'),
    });
  }

  // 2. Prior / input messages: the conversation so far, kept in order as CONTEXT.
  //    Only what this turn's events generate (step 3) is `loss_mask_eligible: true`. A prior assistant message was
  //    generated in an earlier turn (that turn's own trace holds it as trainable), so here it is context only:
  //    `loss_mask_eligible: false` / `is_model_output: false`. Otherwise the same old answer would be trained on
  //    again in every later trace of the session. Prior tool results are never model output.
  const context = buildContextMessages(inputMessages, events, { include, dataDirs, makeInputOrigin, makeAssistantOrigin, makeToolOrigin, sensitiveCallIds });
  messages.push(...context);

  // 3. Replay event stream into ordered assistant / tool messages
  let curAssistant = null;
  let callSeq = 0;

  const ensureAssistant = (ts) => {
    if (!curAssistant) {
      curAssistant = {
        role: 'assistant',
        reasoning_content: null,
        reasoning_type: 'unavailable',
        _thinkingBuf: '',
        _thinkingSeen: false,
        _thinkingRedacted: false,
        _thinkingSummarized: false,
        _textBuf: '',
        tool_calls: [],
        timestamp: ts ? new Date(ts).toISOString() : new Date().toISOString(),
      };
    }
    return curAssistant;
  };

  const flushAssistant = () => {
    if (!curAssistant) return;
    const hasContent = curAssistant._textBuf.length > 0;
    const hasThinking = curAssistant._thinkingBuf.length > 0;
    const hasCalls = curAssistant.tool_calls.length > 0;

    if (!hasContent && !hasThinking && !hasCalls) {
      curAssistant = null;
      return;
    }

    let reasoning_type = 'unavailable';
    let reasoning_content = null;
    if (include.thinking) {
      if (hasThinking) {
        reasoning_content = curAssistant._thinkingBuf;
        reasoning_type = curAssistant._thinkingSummarized ? 'summarized' : 'complete';
      } else {
        reasoning_content = null;
        reasoning_type = 'unavailable';
      }
    }

    messages.push({
      role: 'assistant',
      reasoning_content,
      reasoning_type,
      content: include.assistantMessage ? (hasContent ? curAssistant._textBuf : null) : null,
      tool_calls: include.toolCalls ? curAssistant.tool_calls : [],
      loss_mask_eligible: true,
      is_model_output: true,
      origin: makeAssistantOrigin(),
      timestamp: curAssistant.timestamp,
    });
    curAssistant = null;
  };

  let finalAnswer = null;
  let hadErrorEvent = false;
  let lastErrorMessage = '';

  for (const ev of Array.isArray(events) ? events : []) {
    if (!ev || typeof ev !== 'object') continue;
    const ts = typeof ev.t === 'number' ? ev.t : Date.now();

    switch (ev.type) {
      case 'thinking.start': {
        if (!include.thinking) break;
        const a = ensureAssistant(ts);
        a._thinkingSeen = true;
        if (ev.redacted) a._thinkingRedacted = true;
        if (ev.summarized) a._thinkingSummarized = true;
        break;
      }
      case 'thinking.delta': {
        if (!include.thinking) break;
        const a = ensureAssistant(ts);
        a._thinkingSeen = true;
        if (ev.summarized) a._thinkingSummarized = true;
        if (typeof ev.text === 'string') a._thinkingBuf += ev.text;
        break;
      }
      case 'thinking.end': {
        break;
      }
      case 'text.delta':
      case 'assistant.delta': {
        const a = ensureAssistant(ts);
        if (typeof ev.text === 'string') a._textBuf += ev.text;
        break;
      }
      case 'tool.call': {
        const a = ensureAssistant(ts);
        callSeq++;
        const id = typeof ev.id === 'string' && ev.id.trim() ? ev.id.trim() : `tc_${callSeq}`;
        const name = String(ev.name || 'unknown_tool');
        const argsObj = safeParseArgs(ev.args);
        const filePath = extractPathFromArgs(argsObj);
        const command = extractCommandFromArgs(argsObj);
        const sensitive = isSensitiveFilePath(filePath, dataDirs);
        if (sensitive) sensitiveCallIds.add(id);
        if (filePath) touchedFiles.push(filePath);

        let argsString;
        if (sensitive && argsObj) {
          const redactedArgs = { ...argsObj };
          for (const k of ['content', 'new_string', 'old_string', 'newText', 'oldText', 'new_source', 'edits']) {
            if (k in redactedArgs) redactedArgs[k] = EXCLUDED_FILE_PLACEHOLDER;
          }
          argsString = JSON.stringify(redactedArgs);
        } else {
          argsString = typeof ev.args === 'string' ? ev.args : JSON.stringify(ev.args ?? {});
        }

        const isTest = TEST_CMD_RE.test(command);
        callById.set(id, { id, name, argsObj, filePath, command, sensitive, isTest });

        a.tool_calls.push({
          id,
          type: 'function',
          function: {
            name,
            arguments: argsString,
          },
        });

        if (GM_DECISION_TOOLS.has(name)) {
          gmDecisions.push({
            tool_call_id: id,
            tool: name,
            timestamp: new Date(ts).toISOString(),
            summary: argsObj ? (argsObj.title || argsObj.objective || argsObj.prompt || argsObj.message || argsObj.taskId || name) : name,
            origin: makeAssistantOrigin(),
          });
        }
        if (INTER_AGENT_TOOLS.has(name)) {
          interAgentMessages.push({
            tool_call_id: id,
            tool: name,
            direction: name.includes('read') ? 'inbound' : 'outbound',
            timestamp: new Date(ts).toISOString(),
            origin: makeAssistantOrigin(),
          });
        }
        break;
      }
      case 'tool.result': {
        flushAssistant();
        const id = typeof ev.id === 'string' && ev.id.trim() ? ev.id.trim() : `tc_orphan_${callSeq}`;
        const call = callById.get(id) || null;
        const ok = ev.ok !== false;
        const isSensitive = sensitiveCallIds.has(id) || (call && call.sensitive);
        const rawOutput = isSensitive
          ? EXCLUDED_FILE_PLACEHOLDER
          : typeof ev.output === 'string'
            ? ev.output
            : typeof ev.summary === 'string'
              ? ev.summary
              : '';

        if (include.toolResults) {
          messages.push({
            role: 'tool',
            tool_call_id: id,
            name: call ? call.name : String(ev.name || ''),
            content: rawOutput,
            ok,
            summary: typeof ev.summary === 'string' ? ev.summary : (ok ? 'ok' : 'error'),
            duration_ms: typeof ev.ms === 'number' ? ev.ms : null,
            loss_mask_eligible: false,
            is_model_output: false,
            origin: makeToolOrigin(),
            timestamp: new Date(ts).toISOString(),
          });
        }

        if (call && call.isTest) {
          testResults.push({
            tool_call_id: id,
            command: call.command,
            exit_ok: ok,
            summary: typeof ev.summary === 'string' ? ev.summary : (ok ? 'passed' : 'failed'),
            output: rawOutput.slice(0, 2000),
            timestamp: new Date(ts).toISOString(),
          });
        }

        if (!ok) {
          pendingErrors.push({
            tool_call_id: id,
            name: call ? call.name : '',
            summary: String(ev.summary || rawOutput).slice(0, 200),
          });
        } else if (pendingErrors.length > 0) {
          const prev = pendingErrors.shift();
          errorRecoveries.push({
            error_tool_call_id: prev.tool_call_id,
            error_tool: prev.name,
            error_summary: prev.summary,
            recovery_tool_call_id: id,
            recovery_tool: call ? call.name : '',
            recovered: true,
          });
        }
        break;
      }
      case 'files.changed': {
        for (const f of Array.isArray(ev.files) ? ev.files : []) {
          if (f && typeof f.path === 'string') touchedFiles.push(f.path);
        }
        break;
      }
      case 'workflow.plan':
      case 'workflow.update':
      case 'swarm.task':
      case 'swarm.post':
      case 'gm.decision': {
        gmDecisions.push({
          type: ev.type,
          timestamp: new Date(ts).toISOString(),
          summary: String(ev.summary || ev.title || ev.note || ev.type).slice(0, 300),
          origin: ev.origin && typeof ev.origin === 'object' ? ev.origin : makeAssistantOrigin(),
        });
        break;
      }
      case 'error': {
        hadErrorEvent = true;
        lastErrorMessage = String(ev.message || 'error');
        break;
      }
      default:
        break;
    }
  }

  flushAssistant();

  for (const prev of pendingErrors) {
    errorRecoveries.push({
      error_tool_call_id: prev.tool_call_id,
      error_tool: prev.name,
      error_summary: prev.summary,
      recovery_tool_call_id: null,
      recovery_tool: null,
      recovered: false,
    });
  }

  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'assistant' && typeof messages[i].content === 'string' && messages[i].content.trim()) {
      finalAnswer = messages[i].content;
      break;
    }
  }

  return {
    messages,
    finalAnswer,
    touchedFiles,
    testResults,
    errorRecoveries,
    gmDecisions,
    interAgentMessages,
    hadErrorEvent,
    lastErrorMessage,
  };
}

// Extract git/file diffs by reusing server/diffs.js toolDiff() and attach provenance origin
export function extractDiffsFromEvents(events = [], dataDirs = [], origin = null) {
  const list = Array.isArray(events) ? events : [];
  const seenIds = new Set();
  const diffs = [];

  for (const ev of list) {
    if (!ev || !ev.id) continue;
    if (ev.type !== 'tool.call' && ev.type !== 'files.changed') continue;
    if (seenIds.has(ev.id)) continue;
    seenIds.add(ev.id);
    try {
      const d = toolDiff(list, ev.id);
      if (!d) continue;
      if (isSensitiveFilePath(d.file, dataDirs)) {
        diffs.push({
          tool_call_id: ev.id,
          tool: d.tool,
          file: d.file,
          kind: d.kind,
          lines: [EXCLUDED_FILE_PLACEHOLDER],
          add: 0,
          del: 0,
          excluded_sensitive: true,
          ...(origin ? { origin } : {}),
        });
      } else {
        diffs.push({
          tool_call_id: ev.id,
          tool: d.tool,
          file: d.file,
          kind: d.kind,
          lines: Array.isArray(d.lines) ? d.lines.slice(0, 400) : [],
          add: Number(d.add) || 0,
          del: Number(d.del) || 0,
          ...(origin ? { origin } : {}),
        });
      }
    } catch {
      /* never fail trajectory normalization on diff extraction */
    }
  }
  return diffs;
}

// Determine outcome status separating agent self-report vs test verification
export function computeOutcome({
  completionState = 'complete',
  aborted = false,
  timedOut = false,
  cancelled = false,
  error = null,
  hadErrorEvent = false,
  agentReported = null,
  testResults = [],
  errorRecoveries = [],
  finalAnswer = null,
} = {}) {
  let agent_reported_status = 'unknown';
  if (agentReported && ['success', 'partial_success', 'failed'].includes(agentReported)) {
    agent_reported_status = agentReported;
  } else if (typeof finalAnswer === 'string') {
    const m = finalAnswer.match(/RESULT:\s*\**\s*(done|partial|failed)\b/i);
    if (m) {
      const v = m[1].toLowerCase();
      agent_reported_status = v === 'done' ? 'success' : v === 'partial' ? 'partial_success' : 'failed';
    } else if (!error && !aborted && !timedOut && !cancelled && !hadErrorEvent && finalAnswer.trim()) {
      agent_reported_status = 'success';
    }
  }

  const hasTests = Array.isArray(testResults) && testResults.length > 0;
  const lastTest = hasTests ? testResults[testResults.length - 1] : null;
  const anyTestPassed = hasTests && testResults.some((t) => t.exit_ok);
  const lastTestPassed = !!(lastTest && lastTest.exit_ok);
  const verified = hasTests && lastTestPassed;
  const verification_source = hasTests ? 'tests' : (error || hadErrorEvent) ? 'error' : 'none';

  let interrupted_reason = null;
  let status;
  if (completionState === 'incomplete') {
    status = 'interrupted';
    interrupted_reason = 'crash';
  } else if (timedOut) {
    status = 'interrupted';
    interrupted_reason = 'timeout';
  } else if (cancelled) {
    status = 'interrupted';
    interrupted_reason = 'cancelled';
  } else if (aborted) {
    status = 'interrupted';
    interrupted_reason = 'aborted';
  } else if (error || hadErrorEvent || agent_reported_status === 'failed') {
    status = anyTestPassed && agent_reported_status === 'partial_success' ? 'partial_success' : 'failed';
  } else if (hasTests && !lastTestPassed) {
    status = anyTestPassed ? 'partial_success' : 'failed';
  } else if (agent_reported_status === 'partial_success') {
    status = 'partial_success';
  } else if (verified) {
    status = 'success';
  } else {
    status = 'unverified';
  }

  return {
    status,
    completion_state: completionState === 'incomplete' ? 'incomplete' : 'complete',
    agent_reported_status,
    verified,
    verification_source,
    test_results: testResults,
    error_recoveries: errorRecoveries,
    interrupted_reason,
    final_answer: finalAnswer,
  };
}

// Compute 3 distinct token counters:
//   - recorded (total): all recorded message tokens
//   - model_generated: assistant-generated tokens (technical output, independent of training policy)
//   - training_eligible: model_generated tokens ONLY when legally training-eligible, else 0
export function computeTokenEstimates(messages = [], { trainingEligible = false } = {}) {
  let recorded = 0;
  let model_generated = 0;
  let reasoning = 0;
  let assistant_turns = 0;
  let tool_calls = 0;

  for (const m of messages) {
    if (!m || typeof m !== 'object') continue;
    let tok = 4;
    if (typeof m.content === 'string') tok += estimateTokens(m.content);
    if (typeof m.reasoning_content === 'string' && m.reasoning_content.length) {
      const rt = estimateTokens(m.reasoning_content);
      tok += rt;
      reasoning += rt;
    }
    if (Array.isArray(m.tool_calls) && m.tool_calls.length) {
      tool_calls += m.tool_calls.length;
      tok += estimateTokens(JSON.stringify(m.tool_calls));
    }
    recorded += tok;
    const isOut = m.role === 'assistant' && (m.loss_mask_eligible !== false && m.is_model_output !== false);
    if (m.role === 'assistant') {
      assistant_turns++;
      if (isOut) model_generated += tok;
    }
  }

  const training_eligible = trainingEligible ? model_generated : 0;
  return {
    recorded,
    total: recorded,
    model_generated,
    training_eligible,
    trainable: training_eligible,
    reasoning,
    assistant_turns,
    tool_calls,
  };
}

export function normalizeTrajectory(raw = {}) {
  const trajectory_id = raw.trajectory_id || makeTrajectoryId();
  const startedMs = typeof raw.startedAt === 'number' ? raw.startedAt : Date.now();
  const endedMs = typeof raw.endedAt === 'number' ? raw.endedAt : null;
  const targets = raw.targets && typeof raw.targets === 'object' ? raw.targets : {};

  const identity = resolveAgentIdentity({
    model: raw.model,
    sourceAgent: raw.source_agent || raw.sourceAgent,
    sourceModel: raw.source_model || raw.sourceModel,
  });

  const agent_role = AGENT_ROLES.includes(raw.agent_role) ? raw.agent_role : 'solo';

  const policy = raw.policy && typeof raw.policy === 'object'
    ? raw.policy
    : evaluateProviderPolicy({
        model: raw.model,
        source_agent: identity.source_agent,
        source_model: identity.source_model,
        provider: identity.api_provider,
        execution_harness: identity.execution_harness,
        api_provider: identity.api_provider,
        workspace: raw.workspace || '',
        dataDir: raw.dataDir || '',
        overrides: raw.overrides || null,
      });

  const parentTaskId = raw.parent_task_id != null
    ? String(raw.parent_task_id)
    : raw.parentTaskId != null
      ? String(raw.parentTaskId)
      : null;

  const provenance = buildProvenance({
    agentRole: agent_role,
    primaryPolicy: policy,
    participants: raw.participants || [],
    parentTaskId,
    dataDir: raw.dataDir || '',
    overrides: raw.overrides || null,
  });

  const effectiveTrainingAllowed = !!(policy.training_allowed && provenance.status === 'verified');
  const effectivePolicy = {
    ...policy,
    training_allowed: effectiveTrainingAllowed,
    training_status: provenance.status === 'mixed_restricted' ? 'restricted' : policy.training_status,
    policy_basis: provenance.status === 'mixed_restricted' ? provenance.reason : policy.policy_basis,
  };

  const built = buildMessagesFromEvents({
    systemPrompt: raw.systemPrompt || '',
    inputMessages: raw.inputMessages || [],
    events: raw.events || [],
    dataDirs: raw.dataDirs || [],
    targets,
    agentRole: agent_role,
    primaryPolicy: effectivePolicy,
    hasRestrictedUpstream: provenance.has_restricted_upstream,
  });

  const diffOrigin = {
    role: agent_role,
    provider: effectivePolicy.model_provider,
    harness: effectivePolicy.execution_harness,
    model: effectivePolicy.model_name,
    derived_from_restricted: !effectiveTrainingAllowed || provenance.has_restricted_upstream,
  };

  const gitDiff = targets.gitDiff !== false
    ? (Array.isArray(raw.gitDiff) ? raw.gitDiff : extractDiffsFromEvents(raw.events || [], raw.dataDirs || [], diffOrigin))
    : [];

  const allFiles = [
    ...built.touchedFiles,
    ...gitDiff.map((d) => d && d.file).filter(Boolean),
    ...(Array.isArray(raw.files) ? raw.files : []),
  ];
  const languages = Array.isArray(raw.languages) && raw.languages.length
    ? raw.languages
    : detectLanguages(allFiles);

  const testResults = targets.testResults !== false ? built.testResults : [];
  const errorRecoveries = targets.errorRecovery !== false ? built.errorRecoveries : [];

  const outcome = computeOutcome({
    completionState: raw.completionState || 'complete',
    aborted: !!raw.aborted,
    timedOut: !!raw.timedOut,
    cancelled: !!raw.cancelled,
    error: raw.error || null,
    hadErrorEvent: built.hadErrorEvent,
    agentReported: raw.agentReported || null,
    testResults,
    errorRecoveries,
    finalAnswer: built.finalAnswer,
  });

  const token_estimates = computeTokenEstimates(built.messages, { trainingEligible: effectiveTrainingAllowed });
  const thinkingTypes = [...new Set(
    built.messages
      .filter((m) => m.role === 'assistant')
      .map((m) => m.reasoning_type || 'unavailable'),
  )];
  const has_thinking = built.messages.some(
    (m) => m.role === 'assistant' && typeof m.reasoning_content === 'string' && m.reasoning_content.length > 0,
  );

  const tools = targets.toolDefinitions !== false ? normalizeToolDefs(raw.tools || []) : [];

  // Backward-compatible license_eligibility view aligned with effectivePolicy
  const license_eligibility = {
    provider: effectivePolicy.model_provider,
    model_provider: effectivePolicy.model_provider,
    execution_harness: effectivePolicy.execution_harness,
    api_provider: effectivePolicy.api_provider,
    model_license: effectivePolicy.model_license,
    code_license: effectivePolicy.code_license,
    collection_allowed: effectivePolicy.collection_allowed,
    thinking_collection_allowed: effectivePolicy.thinking_collection_allowed,
    training_allowed: effectivePolicy.training_allowed ? 'allowed' : effectivePolicy.training_status,
    redistribution_allowed: effectivePolicy.redistribution_allowed ? 'allowed' : effectivePolicy.redistribution_status,
    policy_version: effectivePolicy.policy_version,
    policy_basis: effectivePolicy.policy_basis,
    custom_agreement: effectivePolicy.custom_agreement,
    notes: effectivePolicy.policy_basis,
  };

  return {
    schema_version: SCHEMA_VERSION,
    trajectory_id,
    session_id: String(raw.session_id || raw.sessionId || ''),
    task_id: String(raw.task_id || raw.taskId || raw.turnId || trajectory_id),
    parent_task_id: parentTaskId,
    agent_role,
    source_agent: identity.source_agent,
    source_model: identity.source_model,
    environment: {
      os: raw.os || process.platform,
      arch: raw.arch || process.arch,
      shell: raw.shell || (process.platform === 'win32' ? 'pwsh' : path.basename(process.env.SHELL || 'sh')),
      workspace: raw.workspace || '',
      worktree: raw.worktree || null,
      git_branch: raw.gitBranch || null,
      languages,
      permission_mode: raw.permission || 'ask',
    },
    tools,
    messages: built.messages,
    outcome,
    artifacts: {
      git_diff: gitDiff,
      task_dependencies: Array.isArray(raw.taskDependencies) ? raw.taskDependencies : [],
      inter_agent_messages: targets.interAgent !== false ? [...built.interAgentMessages, ...(Array.isArray(raw.interAgentMessages) ? raw.interAgentMessages : [])] : [],
      gm_decisions: targets.gmDecisions !== false ? [...built.gmDecisions, ...(Array.isArray(raw.gmDecisions) ? raw.gmDecisions : [])] : [],
    },
    metadata: {
      created_at: new Date(endedMs || startedMs).toISOString(),
      started_at: new Date(startedMs).toISOString(),
      ended_at: endedMs ? new Date(endedMs).toISOString() : null,
      duration_ms: endedMs ? Math.max(0, endedMs - startedMs) : 0,
      turn_id: raw.turnId || null,
      project_id: projectKeyOf(raw.workspace || ''),
      provider: identity.api_provider,
      policy: effectivePolicy,
      provenance,
      license_eligibility,
      token_estimates,
      thinking_summary: {
        has_thinking,
        types: thinkingTypes.length ? thinkingTypes : ['unavailable'],
      },
      capture_targets: targets,
      history_format: HISTORY_FORMAT,
    },
  };
}
