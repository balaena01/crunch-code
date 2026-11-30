// Claude Code as an external harness, driven like the Claude Agent SDK does it:
//   claude -p --input-format stream-json --output-format stream-json --verbose
//          --include-partial-messages --permission-prompt-tool stdio ...
// stdin/stdout carry one JSON object per line:
//   → {type:'control_request', request_id, request:{subtype:'initialize'|'interrupt'}}
//   → {type:'user', message:{role:'user', content}}          (one turn)
//   ← {type:'system', subtype:'init', session_id, …}
//   ← {type:'stream_event', event:{…Anthropic stream event…}}  (text / thinking deltas)
//   ← {type:'assistant'|'user', message:{content:[…]}}         (tool_use / tool_result blocks)
//   ← {type:'control_request', request:{subtype:'can_use_tool', tool_name, input, tool_use_id}}
//   → {type:'control_response', response:{subtype:'success', request_id, response:{behavior, toolUseID}}}
//   ← {type:'control_cancel_request', request_id}               (the CLI withdrew a question)
//   ← {type:'result', subtype, result, session_id, usage, is_error}
// Each turn is one process; the conversation continues with --resume <session id>.
// The orchestrator adds: jsonSchema (--json-schema: the answer arrives as structured_output),
// disallowedTools (--disallowedTools: the planner / reviewer never get the write tools) and
// maxTurns (--max-turns: a worker profile's step limit).
// Claude Code asks before edits and shell commands (permission mode "default"); every such
// question becomes a BOSS ENCOUNTER, so nothing runs without the user's say.

import path from 'node:path';
import { resolveBin, spawnBin, runBin, readJsonLines, openTerminal } from './bin.js';
import { estimateTokens, contentText } from '../tokens.js';
import { describeForApproval } from '../tools.js';

export const ID = 'claude-code';
export const LABEL = 'Claude Code';
const BIN_ENV = 'CLAUDE_BIN'; // CRUNCH_CLAUDE_BIN
export const INSTALL_HINT = 'https://docs.claude.com/en/docs/claude-code/setup';
const bin = () => resolveBin('claude', BIN_ENV);
// --permission-prompt-tool stdio: permission questions come to us as can_use_tool (as in the Agent SDK)
const BASE_ARGS = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--permission-prompt-tool', 'stdio'];

// ── status / login ──────────────────────────────────────────────────────
// account details are kept to the sign-in method and plan (no e-mail, no org)
export async function status() {
  const b = bin();
  if (!b) return { installed: false };
  const v = await runBin(b, ['--version'], { timeout: 20000 });
  const version = (v.stdout.match(/\d+\.\d+\.\d+/) || [''])[0];
  const s = await runBin(b, ['auth', 'status', '--json'], { timeout: 20000 });
  let auth = null;
  try {
    auth = JSON.parse(s.stdout);
  } catch {
    auth = null;
  }
  return {
    installed: true,
    version,
    path: b.path,
    loggedIn: !!(auth && auth.loggedIn),
    account: auth && auth.loggedIn ? { method: auth.authMethod || '', plan: auth.subscriptionType || '', provider: auth.apiProvider || '' } : null,
    error: auth ? null : (s.stderr || s.stdout || 'claude auth status failed').trim().slice(0, 300),
  };
}

// ── plan usage: Claude Code's own /usage command ─────────────────────────
// "claude -p /usage" prints the plan's usage (the same text as /usage in the CLI) without a model turn.
// A CLI older than USAGE_MIN_VERSION is not asked: there "/usage" could go to the model as a prompt.
export const USAGE_MIN_VERSION = '2.1.318';
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const HAS_EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

export function versionAtLeast(v, min) {
  const a = String(v || '').split('.').map(Number);
  const b = String(min).split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
  }
  return true;
}

// "Dec 1, 12:59pm (Asia/Tokyo)" or "3pm (Asia/Tokyo)" → epoch ms in this computer's time zone, or null
export function claudeResetTime(text, now = Date.now()) {
  const m = String(text || '').match(/(?:([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(?:at\s+)?)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)/i);
  if (!m) return null;
  let hour = Number(m[3]) % 12;
  if (/pm/i.test(m[5])) hour += 12;
  const base = new Date(now);
  const d = new Date(base.getFullYear(), base.getMonth(), base.getDate(), hour, Number(m[4] || 0), 0, 0);
  if (m[1]) {
    const mon = MONTHS.indexOf(m[1].toLowerCase());
    if (mon < 0) return null;
    d.setMonth(mon, Number(m[2]));
    // a date already more than a day behind is next year's
    if (d.getTime() < now - 86400000) d.setFullYear(d.getFullYear() + 1);
  } else if (d.getTime() < now - 60000) d.setDate(d.getDate() + 1);
  return d.getTime();
}

// the /usage text → { bars: [{ minutes, scope, usedPercent, resetsAt, resetsText }], detail }
// lines with an e-mail address or an organization are left out (the page never shows them)
export function parseClaudeUsage(text) {
  const bars = [];
  const rest = [];
  for (const raw of String(text || '').replace(/\r/g, '').split('\n')) {
    if (/organi[sz]ation/i.test(raw) || HAS_EMAIL.test(raw)) continue;
    const m = raw.match(/^\s*([^:]{2,80}?):\s*(\d+(?:\.\d+)?)%\s*used(?:\s*[·•|-]\s*resets\s+(.+?))?\s*$/i);
    if (!m) {
      rest.push(raw);
      continue;
    }
    const label = m[1].trim();
    const scope = (label.match(/\(([^)]*)\)/) || [])[1] || '';
    const minutes = /session/i.test(label) ? 300 : /week/i.test(label) ? 10080 : null;
    bars.push({ minutes, label: minutes ? '' : label, scope: /^all models$/i.test(scope) ? '' : scope, usedPercent: Number(m[2]), resetsAt: claudeResetTime(m[3]), resetsText: (m[3] || '').trim() });
  }
  const detail = rest.join('\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, 4000);
  return { bars, detail };
}

export async function usage({ version, cwd } = {}) {
  const b = bin();
  if (!b) return { state: 'notInstalled' };
  if (!versionAtLeast(version, USAGE_MIN_VERSION)) return { state: 'old', version: version || '?', min: USAGE_MIN_VERSION };
  const r = await runBin(b, ['-p', '/usage'], { cwd, timeout: 60000, input: '' });
  if (r.code !== 0) return { state: 'error', error: (r.stderr || r.stdout || 'claude -p /usage failed').replace(EMAIL, '…').trim().slice(0, 300) };
  const parsed = parseClaudeUsage(r.stdout);
  return { state: 'ok', source: 'claude -p /usage', ...parsed };
}

// a rate_limit_event during a turn → our 'limit' event (shown at once in the ARENA and the quest log), or null
// when there is nothing to say: 'allowed_warning' = the window is nearly used up, 'rejected' = it is used up
const LIMIT_WINDOW = { five_hour: [300, ''], seven_day: [10080, ''], seven_day_opus: [10080, 'Opus'], seven_day_sonnet: [10080, 'Sonnet'] };
export function limitEventOf(info = {}) {
  const level = info.status === 'rejected' ? 'reached' : info.status === 'allowed_warning' ? 'warning' : '';
  if (!level) return null;
  const [minutes, scope] = LIMIT_WINDOW[info.rateLimitType] || [null, ''];
  const u = Number(info.utilization);
  return { type: 'limit', source: 'claude-code', label: 'Claude Code', level, minutes, scope, usedPercent: Number.isFinite(u) ? Math.round(u * 1000) / 10 : null, resetsAt: Number(info.resetsAt) ? Number(info.resetsAt) * 1000 : null };
}

export const LOGIN_METHODS = [
  { id: 'claudeai', args: ['auth', 'login', '--claudeai'] },
  { id: 'console', args: ['auth', 'login', '--console'] },
];

export function login(method = 'claudeai') {
  const b = bin();
  if (!b) return false;
  const m = LOGIN_METHODS.find((x) => x.id === method) || LOGIN_METHODS[0];
  return openTerminal(b, m.args, 'Claude Code login');
}

export async function logout() {
  const b = bin();
  if (!b) return { ok: false };
  const r = await runBin(b, ['auth', 'logout'], { timeout: 20000 });
  return { ok: r.code === 0, output: (r.stdout || r.stderr).trim().slice(0, 300) };
}

// ── models: the CLI's own list, from the SDK initialize handshake (no tokens used) ──
export function listModels({ cwd } = {}) {
  const b = bin();
  if (!b) return Promise.resolve([]);
  return new Promise((resolve, reject) => {
    const child = spawnBin(b, BASE_ARGS, { cwd: cwd || process.cwd() });
    let settled = false;
    const finish = (err, models) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        child.stdin.end();
        child.kill();
      } catch {
        /* gone */
      }
      if (err) reject(err);
      else resolve(models);
    };
    const timer = setTimeout(() => finish(new Error('claude did not answer the initialize request')), 30000);
    let stderr = '';
    child.stderr.on('data', (d) => (stderr = (stderr + d).slice(-2000)));
    child.on('error', (err) => finish(err));
    child.on('exit', (code) => finish(new Error(`claude exited (${code}) ${stderr.trim().slice(0, 200)}`)));
    readJsonLines(child.stdout, (msg) => {
      if (msg.type !== 'control_response' || !msg.response || msg.response.request_id !== 'init') return;
      const r = msg.response.response || {};
      const models = (Array.isArray(r.models) ? r.models : []).map((m) => ({
        id: String(m.value),
        label: String(m.displayName || m.value),
        description: String(m.description || ''),
        efforts: m.supportsEffort && Array.isArray(m.supportedEffortLevels) && m.supportedEffortLevels.length ? m.supportedEffortLevels.map(String) : null,
        vision: true,
      }));
      finish(null, models);
    });
    child.stdin.write(`${JSON.stringify({ type: 'control_request', request_id: 'init', request: { subtype: 'initialize', hooks: null } })}\n`);
  });
}

// ── approvals: Claude Code's permission prompt → our BOSS ENCOUNTER ──────
// Bash and PowerShell are both commands: ALWAYS covers the command's head (approvals.js), not the tool
const TOOL_AS = { Bash: 'run_command', PowerShell: 'run_command', Edit: 'edit_file', MultiEdit: 'edit_file', NotebookEdit: 'edit_file', Write: 'write_file' };
const within = (dir, p) => {
  const rel = path.relative(dir, p);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

// scratch: the session's scratch folder; a file there is treated like one in the workspace
async function approvalFor(name, input, workspace, scratch = null) {
  const as = TOOL_AS[name] || name;
  const file = input.file_path || input.notebook_path || '';
  const abs = file ? path.resolve(workspace, file) : '';
  const inScratch = !!file && !!scratch && within(scratch, abs);
  const rel = inScratch ? abs : file ? path.relative(workspace, abs) : '';
  const outside = !!file && !inScratch && !within(workspace, abs);
  // Bash (bash) and PowerShell read ' as a quote, like sh
  const opts = { roots: scratch ? [scratch] : [], dialect: 'posix' };
  try {
    if (as === 'run_command') return { tool: as, details: await describeForApproval('run_command', { command: input.command || '' }, workspace, opts) };
    if (outside) return { tool: as, details: { target: file, note: 'outside the session folder', preview: JSON.stringify(input, null, 2).slice(0, 1600), risk: 'high' } };
    if (name === 'Write') return { tool: as, details: await describeForApproval('write_file', { path: rel, content: input.content || '' }, workspace, opts) };
    if (name === 'Edit') return { tool: as, details: await describeForApproval('edit_file', { path: rel, old_string: input.old_string || '', new_string: input.new_string || '' }, workspace, opts) };
    if (name === 'MultiEdit' && Array.isArray(input.edits)) {
      const first = input.edits[0] || {};
      const d = await describeForApproval('edit_file', { path: rel, old_string: first.old_string || '', new_string: first.new_string || '' }, workspace, opts);
      return { tool: as, details: { ...d, note: `${input.edits.length} edits` } };
    }
  } catch {
    /* fall through to the generic card */
  }
  const target = file || input.command || input.url || input.pattern || input.path || '';
  return { tool: as, details: { target: String(target), preview: JSON.stringify(input, null, 2).slice(0, 1600), risk: 'medium' } };
}

// ── one turn ─────────────────────────────────────────────────────────────
// our message content (string or text / image_url parts) → Anthropic content blocks
function toClaudeContent(content) {
  if (!Array.isArray(content)) return String(content || '');
  const images = [];
  const texts = [];
  for (const p of content) {
    if (p && p.type === 'image_url') {
      const m = String((p.image_url && p.image_url.url) || '').match(/^data:(image\/[\w.+-]+);base64,(.+)$/);
      if (m) images.push({ type: 'image', source: { type: 'base64', media_type: m[1], data: m[2] } });
    } else if (p && p.type === 'text') {
      texts.push({ type: 'text', text: String(p.text || '') });
    }
  }
  return [...images, ...texts];
}

const resultText = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((b) => (b && b.type === 'text' ? b.text : b && b.type === 'image' ? '[image]' : '')).join('\n') : '');
const headline = (s) => {
  const line = String(s || '').split('\n').find((l) => l.trim()) || '';
  return line.length > 70 ? `${line.slice(0, 69)}…` : line;
};

// runTurn({ messages, emit, signal, approve, workspace, model, effort, appendSystemPrompt,
//           resume, onSession, permission, jsonSchema, disallowedTools, maxTurns }) — resolves
//           when the turn is over
// scratch: the session's scratch folder — given with --add-dir, so Claude Code reads there without asking
// (writes still ask, like in the workspace)
export function runTurn({ messages, emit, signal, approve, workspace, model, effort, appendSystemPrompt, resume, onSession, permission = 'ask', jsonSchema = null, disallowedTools = null, maxTurns = null, equipKit = null, scratch = null }) {
  const b = bin();
  if (!b) throw new Error('Claude Code (claude) is not installed');
  const last = messages[messages.length - 1];
  // the CLI always asks (default mode) and our approvals answer by the session's permission mode;
  // READ ONLY uses plan mode so Claude plans instead of trying edits that would be refused
  const args = [...BASE_ARGS, '--include-partial-messages', '--permission-mode', permission === 'read' ? 'plan' : 'default'];
  if (scratch) args.push('--add-dir', scratch);
  if (model && model !== 'default') args.push('--model', model);
  if (effort && effort !== 'off') args.push('--effort', effort);
  if (resume) args.push('--resume', resume);
  if (appendSystemPrompt) args.push('--append-system-prompt', appendSystemPrompt);
  if (jsonSchema) args.push('--json-schema', JSON.stringify(jsonSchema));
  if (Array.isArray(disallowedTools) && disallowedTools.length) args.push('--disallowedTools', disallowedTools.join(','));
  if (maxTurns) args.push('--max-turns', String(maxTurns));
  // the session's equipment: Claude Code runs the MCP servers itself and asks before each use (can_use_tool);
  // its tools "mcp__<equipment>__<tool>" are shown and approved as the equipment's own
  const mcp = equipKit ? equipKit.harnessConfig() : null;
  if (mcp) args.push('--mcp-config', mcp.file);
  const asEquip = (name) => {
    const m = /^mcp__(.+?)__(.+)$/.exec(String(name || ''));
    return m && mcp && mcp.ids.includes(m[1]) ? equipKit.resolve(`${m[1]}/${m[2]}`) : null;
  };

  return new Promise((resolve, reject) => {
    const child = spawnBin(b, args, { cwd: workspace });
    if (mcp) {
      child.once('exit', () => mcp.dispose());
      child.once('error', () => mcp.dispose());
    }
    const send = (obj) => {
      if (!child.stdin.destroyed) child.stdin.write(`${JSON.stringify(obj)}\n`);
    };
    let step = 0;
    let prefillOpen = false;
    let thinkingOpen = false;
    let sawText = false;
    let finalText = '';
    let resultSeen = false;
    let failed = null;
    let stderr = '';
    const toolCalls = new Set();
    const limitsSaid = new Set(); // a limit notice is said once per turn (per level and window)
    const asking = new Map(); // can_use_tool request id → AbortController (closes the encounter if withdrawn)
    const blocks = new Map(); // stream content-block index → kind

    const startStep = (label, tokens) => {
      step++;
      emit({ type: 'step.start', step });
      emit({ type: 'prefill.start', segments: [{ label, tokens: Math.max(1, tokens), cached: false }] });
      prefillOpen = true;
    };
    const endPrefill = () => {
      if (!prefillOpen) return;
      prefillOpen = false;
      emit({ type: 'prefill.end' });
    };
    const closeThinking = () => {
      if (!thinkingOpen) return;
      thinkingOpen = false;
      emit({ type: 'thinking.end' });
    };

    const onAbort = () => {
      send({ type: 'control_request', request_id: `interrupt-${Date.now()}`, request: { subtype: 'interrupt' } });
      setTimeout(() => {
        try {
          child.kill();
        } catch {
          /* gone */
        }
      }, 2500);
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    child.on('error', (err) => reject(err));
    child.stderr.on('data', (d) => (stderr = (stderr + d).slice(-4000)));
    child.on('exit', (code) => {
      if (signal) signal.removeEventListener('abort', onAbort);
      endPrefill();
      closeThinking();
      if (signal && signal.aborted) return reject(new Error('aborted'));
      if (failed) emit({ type: 'error', message: failed });
      else if (!resultSeen) emit({ type: 'error', message: `Claude Code stopped (exit ${code}) ${stderr.trim().split('\n').slice(-3).join(' ')}`.trim() });
      emit({ type: 'step.end', step });
      if (!failed && resultSeen) emit({ type: 'turn.end', messages: [{ role: 'assistant', content: finalText }] });
      resolve();
    });

    readJsonLines(
      child.stdout,
      async (msg) => {
        // subagent traffic (Task tool) carries a parent id; only the main thread is shown
        if (msg.parent_tool_use_id) return;
        switch (msg.type) {
          case 'system':
            if (msg.subtype === 'init' && msg.session_id && onSession) onSession(msg.session_id);
            break;
          case 'rate_limit_event': {
            const lim = limitEventOf(msg.rate_limit_info || {});
            const k = lim && `${lim.level}|${lim.minutes}|${lim.scope}`;
            if (lim && !limitsSaid.has(k)) {
              limitsSaid.add(k);
              emit(lim);
            }
            break;
          }
          case 'stream_event': {
            const ev = msg.event || {};
            if (ev.type === 'content_block_start') {
              const kind = ev.content_block && ev.content_block.type;
              blocks.set(ev.index, kind);
              // the model has started its answer with a thinking block. Some models (Opus 5.5) never send
              // its text (no thinking_delta), so the block start itself says "thinking" to the page
              if (kind === 'thinking' || kind === 'redacted_thinking') {
                endPrefill();
                if (!thinkingOpen) {
                  thinkingOpen = true;
                  emit({ type: 'thinking.start', ...(kind === 'redacted_thinking' ? { redacted: true } : {}) });
                }
              }
            } else if (ev.type === 'content_block_delta') {
              const d = ev.delta || {};
              if (d.type === 'thinking_delta' && d.thinking) {
                endPrefill();
                thinkingOpen = true;
                emit({ type: 'thinking.delta', text: d.thinking });
              } else if (d.type === 'text_delta' && d.text) {
                endPrefill();
                closeThinking();
                sawText = true;
                emit({ type: 'text.delta', text: d.text });
              }
            } else if (ev.type === 'content_block_stop') {
              const kind = blocks.get(ev.index);
              if (kind === 'thinking' || kind === 'redacted_thinking') closeThinking();
            } else if (ev.type === 'message_delta' && ev.usage) {
              // usage arrives with the final result too; nothing to do per message
            }
            break;
          }
          case 'assistant': {
            const content = (msg.message && msg.message.content) || [];
            for (const c of content) {
              if (c.type === 'text' && !sawText && c.text) {
                // no partial messages (older CLI): show the whole block at once
                endPrefill();
                emit({ type: 'text.delta', text: c.text });
              } else if (c.type === 'tool_use' && !toolCalls.has(c.id)) {
                endPrefill();
                closeThinking();
                toolCalls.add(c.id);
                const eq = asEquip(c.name);
                emit({ type: 'tool.call', id: c.id, name: eq ? eq.full : c.name, args: JSON.stringify(c.input || {}), ...(eq ? { equip: eq.equip, card: eq.card } : {}) });
              }
            }
            sawText = false;
            break;
          }
          case 'user': {
            const content = (msg.message && msg.message.content) || [];
            let resultTokens = 0;
            let any = false;
            for (const c of Array.isArray(content) ? content : []) {
              if (c.type !== 'tool_result') continue;
              any = true;
              const out = resultText(c.content);
              resultTokens += estimateTokens(out);
              emit({ type: 'tool.result', id: c.tool_use_id, ok: !c.is_error, summary: c.is_error ? headline(out) || 'error' : headline(out) || 'done', output: out.slice(0, 4000) });
            }
            if (any) {
              emit({ type: 'step.end', step });
              startStep('RESULTS', resultTokens);
            }
            break;
          }
          case 'control_request': {
            const req = msg.request || {};
            if (req.subtype === 'can_use_tool') {
              const input = req.input || {};
              const ctl = new AbortController();
              asking.set(msg.request_id, ctl);
              const onTurnAbort = () => ctl.abort();
              if (signal) signal.addEventListener('abort', onTurnAbort, { once: true });
              const eq = asEquip(req.tool_name);
              const { tool, details } = eq
                ? { tool: `use_equipment:${eq.full}`, details: { target: eq.full, preview: `${eq.full}\n${JSON.stringify(input, null, 2)}`.slice(0, 2000), risk: 'medium', equip: eq.equip } }
                : await approvalFor(req.tool_name, input, workspace, scratch);
              if (req.decision_reason && !details.note) details.note = String(req.decision_reason).slice(0, 200);
              let decision = 'deny';
              try {
                decision = await approve({ id: req.tool_use_id || msg.request_id, tool, emit, signal: ctl.signal, details });
              } catch {
                decision = 'deny';
              }
              if (signal) signal.removeEventListener('abort', onTurnAbort);
              asking.delete(msg.request_id);
              if (ctl.withdrawn) break; // the CLI took the question back: no answer is expected
              const toolUseID = req.tool_use_id;
              const response = decision === 'deny' ? { behavior: 'deny', message: 'The user denied this action. Do not retry it; ask the user or choose another approach.', toolUseID } : { behavior: 'allow', updatedInput: input, toolUseID };
              send({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response } });
            } else {
              send({ type: 'control_response', response: { subtype: 'error', request_id: msg.request_id, error: `unsupported control request: ${req.subtype}` } });
            }
            break;
          }
          case 'control_cancel_request': {
            const ctl = asking.get(msg.request_id);
            if (ctl) {
              ctl.withdrawn = true;
              ctl.abort();
            }
            break;
          }
          case 'result': {
            resultSeen = true;
            endPrefill();
            closeThinking();
            if (msg.session_id && onSession) onSession(msg.session_id);
            const u = msg.usage || {};
            const cacheRead = u.cache_read_input_tokens || 0;
            emit({ type: 'usage', prompt: (u.input_tokens || 0) + cacheRead + (u.cache_creation_input_tokens || 0), completion: u.output_tokens || 0, cacheHit: cacheRead, reasoning: null });
            if (msg.is_error || (msg.subtype && msg.subtype !== 'success')) failed = String(msg.result || (Array.isArray(msg.errors) && msg.errors.join('; ')) || msg.subtype || 'Claude Code reported an error');
            // with --json-schema the validated answer is structured_output; keep it as JSON text
            finalText = msg.structured_output != null ? JSON.stringify(msg.structured_output) : String(msg.result || '');
            child.stdin.end(); // the turn is over; the process exits
            break;
          }
          default:
            break;
        }
      },
      () => {},
    );

    emit({ type: 'turn.start' });
    startStep('PROMPT', estimateTokens(contentText(last && last.content)));
    send({ type: 'control_request', request_id: 'init', request: { subtype: 'initialize', hooks: null } });
    send({ type: 'user', message: { role: 'user', content: toClaudeContent(last && last.content) }, parent_tool_use_id: null, session_id: resume || '' });
  });
}
