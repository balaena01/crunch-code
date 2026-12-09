// Masked Trajectory Logging — Common Schema Normalizer (Sections 3, 4, 7, 11).
// Unifies all Crunch Code agents/harnesses (Claude Code, Codex, Gemini/Antigravity, Grok,
// ACP, CrunchServer, OpenAI-compatible, DeepSeek, Mock, GM, RAID/Swarm workers) into
// one model- and agent-independent trajectory schema.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { toolDiff } from '../diffs.js';
import { estimateTokens, contentText } from '../tokens.js';
import { isSensitiveFilePath, EXCLUDED_FILE_PLACEHOLDER } from './masker.js';

export const SCHEMA_VERSION = '1.0.0';

export const REASONING_TYPES = ['complete', 'summarized', 'unavailable'];
export const OUTCOME_STATUSES = ['success', 'partial_success', 'failed', 'interrupted', 'unverified'];
export const AGENT_ROLES = ['solo', 'gm', 'worker', 'orchestrator', 'swarm_worker'];

// ── Test command detection ──────────────────────────────────────────────
const TEST_CMD_RE = /\b(?:npm\s+test|npm\s+run\s+test|pnpm\s+test|yarn\s+test|bun\s+test|pytest|python(?:3)?\s+-m\s+(?:pytest|unittest)|cargo\s+test|go\s+test|vitest|jest|mocha|rspec|phpunit|mvn\s+test|gradle\s+test|dotnet\s+test|node\s+(?:--test|scripts\/(?:check|i18n-check|secrets-check|server-test|trajectory-test|[\w-]+-test)\.(?:m?js)))\b/i;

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
  let agent = String(sourceAgent || '').trim().toLowerCase();
  let modelStr = String(sourceModel || '').trim();
  let provider = '';

  if (model && typeof model === 'object') {
    if (!modelStr) {
      const p = model.provider === 'harness' ? model.harness : model.provider;
      modelStr = [p, model.model || model.id].filter(Boolean).join('/');
    }
    if (!agent) {
      if (model.provider === 'harness') agent = String(model.harness || 'harness').toLowerCase();
      else if (model.relay) agent = 'crunch-server';
      else agent = String(model.provider || 'unknown').toLowerCase();
    }
    provider = model.provider === 'harness' ? String(model.harness || '') : String(model.provider || '');
  }

  if (!agent) {
    const prefix = modelStr.split('/')[0].toLowerCase();
    agent = prefix || 'unknown';
  }
  if (!provider) provider = agent;

  return {
    source_agent: agent,
    source_model: modelStr || 'unknown',
    provider: provider.toLowerCase(),
  };
}

// Section 11: Provider / license eligibility metadata
export function resolveLicenseEligibility({ provider = '', workspace = '' } = {}) {
  const p = String(provider || '').toLowerCase();
  let training_allowed = 'unknown';
  let redistribution_allowed = 'unknown';
  let notes = 'Verify provider terms of service and repository license before training or redistribution.';

  if (p === 'mock') {
    training_allowed = 'mock';
    redistribution_allowed = 'permissive';
    notes = 'Synthetic mock agent data (test/demo only).';
  } else if (p === 'ollama' || p === 'local' || p === 'vllm') {
    training_allowed = 'open_weights';
    redistribution_allowed = 'permissive';
    notes = 'Local/open-weights runtime; verify specific model weights license.';
  } else if (['claude-code', 'anthropic', 'codex', 'openai', 'gemini', 'antigravity', 'grok', 'xai', 'deepseek'].includes(p)) {
    training_allowed = 'commercial_restricted';
    redistribution_allowed = 'restricted';
    notes = 'Commercial API/harness provider; check provider ToS before using outputs for model training or redistribution.';
  }

  let code_license = 'unknown';
  if (workspace && typeof workspace === 'string') {
    try {
      const pkgPath = path.join(workspace, 'package.json');
      if (fs.existsSync(pkgPath)) {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
        if (typeof pkg.license === 'string' && pkg.license.trim()) {
          code_license = pkg.license.trim().slice(0, 64);
        }
      }
    } catch {
      /* ignore missing/unreadable package.json */
    }
  }

  return { provider: p || 'unknown', code_license, training_allowed, redistribution_allowed, notes };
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
        description: typeof fn.description === 'string' ? fn.description.slice(0, 500) : '',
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

// Reconstruct normalized messages from Crunch Code turn input + event stream.
// Strictly preserves:
//  - reasoning_type ('complete' | 'summarized' | 'unavailable') — NEVER fabricates thinking!
//  - unique tool_call_id matching & parallel tool call ordering
//  - sensitive file content exclusion (server/keyfiles.js + secret filename rules)
//  - per-message `trainable` flag for downstream loss masking
export function buildMessagesFromEvents({
  systemPrompt = '',
  inputMessages = [],
  events = [],
  dataDirs = [],
  targets = {},
} = {}) {
  const include = {
    systemPrompt: targets.systemPrompt !== false,
    userPrompt: targets.userPrompt !== false,
    thinking: targets.thinking !== false,
    assistantMessage: targets.assistantMessage !== false,
    toolCalls: targets.toolCalls !== false,
    toolResults: targets.toolResults !== false,
  };

  const messages = [];
  const callById = new Map(); // id -> { id, name, argsObj, filePath, command, sensitive, isTest }
  const sensitiveCallIds = new Set();
  const touchedFiles = [];
  const testResults = [];
  const errorRecoveries = [];
  const gmDecisions = [];
  const interAgentMessages = [];
  const pendingErrors = []; // { tool_call_id, name, summary }

  // 1. System prompt
  if (include.systemPrompt && typeof systemPrompt === 'string' && systemPrompt.trim()) {
    messages.push({
      role: 'system',
      content: systemPrompt,
      trainable: false,
    });
  }

  // 2. Prior / input messages (system & user context)
  if (Array.isArray(inputMessages)) {
    for (const m of inputMessages) {
      if (!m || typeof m !== 'object') continue;
      const role = m.role;
      const text = contentText(m.content);
      if (role === 'system') {
        if (include.systemPrompt && text.trim()) {
          messages.push({ role: 'system', content: text, trainable: false });
        }
      } else if (role === 'user') {
        if (include.userPrompt && text.trim()) {
          messages.push({ role: 'user', content: text, trainable: false });
        }
      } else if (role === 'assistant' && !events.length) {
        // Fallback when raw normalized messages are provided directly without event stream
        const rc = typeof m.reasoning_content === 'string' && m.reasoning_content.length ? m.reasoning_content : null;
        const rtype = REASONING_TYPES.includes(m.reasoning_type)
          ? m.reasoning_type
          : rc
            ? 'complete'
            : 'unavailable';
        messages.push({
          role: 'assistant',
          reasoning_content: include.thinking ? rc : null,
          reasoning_type: include.thinking ? rtype : 'unavailable',
          content: include.assistantMessage ? (text || null) : null,
          tool_calls: include.toolCalls && Array.isArray(m.tool_calls) ? m.tool_calls : [],
          trainable: true,
        });
      } else if (role === 'tool' && !events.length) {
        if (include.toolResults) {
          messages.push({
            role: 'tool',
            tool_call_id: String(m.tool_call_id || ''),
            name: String(m.name || ''),
            content: text,
            ok: m.ok !== false,
            duration_ms: typeof m.duration_ms === 'number' ? m.duration_ms : null,
            trainable: false,
          });
        }
      }
    }
  }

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
        trainable: true,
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
        // Redacted, empty, or not emitted -> strictly unavailable, NEVER fabricated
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
      trainable: true,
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
        const a = ensureAssistant(ts);
        a._thinkingSeen = true;
        if (ev.redacted) a._thinkingRedacted = true;
        if (ev.summarized) a._thinkingSummarized = true;
        break;
      }
      case 'thinking.delta': {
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

        // Redact sensitive file content inside tool call arguments (e.g. write_file/edit_file on a secret file)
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
          });
        }
        if (INTER_AGENT_TOOLS.has(name)) {
          interAgentMessages.push({
            tool_call_id: id,
            tool: name,
            direction: name.includes('read') ? 'inbound' : 'outbound',
            timestamp: new Date(ts).toISOString(),
          });
        }
        break;
      }
      case 'tool.result': {
        // Flush any open assistant turn BEFORE emitting tool results so ordering matches
        // assistant(tool_calls: [c1, c2]) -> tool(c1) -> tool(c2)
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
            trainable: false,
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

        // Error and recovery tracking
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

  // Unrecovered errors are still recorded as recovered: false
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

  // Final answer is the content of the last assistant message that has text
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

// Extract git/file diffs by reusing server/diffs.js toolDiff()
export function extractDiffsFromEvents(events = [], dataDirs = []) {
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
        });
      }
    } catch {
      /* never fail trajectory normalization on diff extraction */
    }
  }
  return diffs;
}

// Determine outcome status separating agent self-report vs test verification (Section 7)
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

export function computeTokenEstimates(messages = []) {
  let total = 0;
  let trainable = 0;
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
    total += tok;
    if (m.role === 'assistant') {
      assistant_turns++;
      if (m.trainable !== false) trainable += tok;
    }
  }

  return { total, trainable, reasoning, assistant_turns, tool_calls };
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

  const built = buildMessagesFromEvents({
    systemPrompt: raw.systemPrompt || '',
    inputMessages: raw.inputMessages || [],
    events: raw.events || [],
    dataDirs: raw.dataDirs || [],
    targets,
  });

  const gitDiff = targets.gitDiff !== false
    ? (Array.isArray(raw.gitDiff) ? raw.gitDiff : extractDiffsFromEvents(raw.events || [], raw.dataDirs || []))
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

  const token_estimates = computeTokenEstimates(built.messages);
  const thinkingTypes = [...new Set(
    built.messages
      .filter((m) => m.role === 'assistant')
      .map((m) => m.reasoning_type || 'unavailable'),
  )];
  const has_thinking = built.messages.some(
    (m) => m.role === 'assistant' && typeof m.reasoning_content === 'string' && m.reasoning_content.length > 0,
  );

  const tools = targets.toolDefinitions !== false ? normalizeToolDefs(raw.tools || []) : [];

  return {
    schema_version: SCHEMA_VERSION,
    trajectory_id,
    session_id: String(raw.session_id || raw.sessionId || ''),
    task_id: String(raw.task_id || raw.taskId || raw.turnId || trajectory_id),
    parent_task_id: raw.parent_task_id != null ? String(raw.parent_task_id) : (raw.parentTaskId != null ? String(raw.parentTaskId) : null),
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
      provider: identity.provider,
      license_eligibility: raw.licenseEligibility || resolveLicenseEligibility({ provider: identity.provider, workspace: raw.workspace || '' }),
      token_estimates,
      thinking_summary: {
        has_thinking,
        types: thinkingTypes.length ? thinkingTypes : ['unavailable'],
      },
      capture_targets: targets,
    },
  };
}
