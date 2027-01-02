// ACP (Agent Client Protocol): one adapter for every agent CLI that speaks it — Grok Build
// (`grok agent stdio`), Gemini CLI (`gemini --experimental-acp`) and others. JSON-RPC 2.0 over
// stdio, one JSON object per line.
//   → initialize {protocolVersion:1, clientCapabilities:{fs:{…false}, terminal:false}}
//   → (authenticate {methodId})   → session/new {cwd, mcpServers:[]}   (session/load to resume)
//   → session/prompt {sessionId, prompt:[text / image blocks]}   ← {stopReason}
//   ← session/update {update:{sessionUpdate:'agent_message_chunk' | 'agent_thought_chunk' |
//                              'tool_call' | 'tool_call_update' | …}}
//   ← session/request_permission {toolCall, options:[{optionId, kind:'allow_once'|…}]}  (agent → us)
//   → {outcome:{outcome:'selected', optionId}} | {outcome:{outcome:'cancelled'}}
//   → session/cancel (notification) on STOP
//   ← _x.ai/session_notification {sessionId, update:{sessionUpdate:'auto_compact_started' {tokens_used, context_window,
//      percentage} | 'auto_compact_completed' {tokens_before, tokens_after, elapsed_ms} | 'auto_compact_failed' |
//      'auto_compact_cancelled'}}   (Grok Build compacts its conversation; read in grok.exe 1.0.100 without a model
//      call: its docs call the method "Session-specific updates (diff review, retry state, auto-compact)"). One CRUNCH
//      line in the LOG (server/crunch.js crunchEvent). Gemini CLI 0.72 sends nothing over ACP when it compresses its
//      chat (its ChatCompressed event stays inside)
// We offer no file system and no terminal of our own: the agent works with its own tools, and every
// tool that needs permission asks through request_permission, which becomes a BOSS ENCOUNTER (the
// session's permission mode applies). Auto-approve flags (--yolo, --always-approve) are never used.
import fs from 'node:fs';
import { equipmentLookup, lookupDetails, ordinaryLookup, searchEnvelope, searchEvents, searchKitActive, searchSignal } from '../search/events.js';
import os from 'node:os';
import path from 'node:path';
import { spawnBin, readJsonLines, canWriteStdin } from './bin.js';
import { estimateTokens, contentText } from '../tokens.js';
import { sanitizeToolCallArgs, shownEquipmentArgs } from '../computer-use-redact.js';
import { describeForApproval, keyShapeOf, hideKeyArgs, safeEnv } from '../tools.js';
import { stopTurnTree, settleStop } from './proc-tree.js';
import { turnGuard } from './turn-guard.js';
import { beginSteer, isNotice, returnSteers, settleSteer } from '../gm/notice-steer.js';
import { noteWrite } from '../written.js';
import { PS_LOOK } from '../write-cmds.js';
import { keepToolImages, imageFields } from '../tool-images.js';
import { skillsText } from '../skills/index.js';
import { usage } from '../skills/usage.js';
import { crunchEvent } from '../crunch.js';
import { elicitationQuestions, elicitationResult } from '../questions.js';

const CLIENT_INFO = { name: 'crunch-code', title: 'Crunch Code', version: '0.1.0' };
const IMAGE_FILE = /(?:[A-Za-z]:[\\/]|\/)[^\s"'<>|*?\n]+?\.(?:png|jpe?g|gif|webp|bmp|avif)\b/gi;

// ── a JSON-RPC 2.0 peer over a child process ─────────────────────────────
export class AcpPeer {
  // env: variables added to the agent's environment (a Swarm agent's ports and name: its commands inherit them)
  constructor(bin, args, { cwd, label = 'agent', env = null } = {}) {
    this.label = label;
    this.stopping = null; // a STOP's tree stop (runAcpTurn onAbort)
    this.closed = false;
    this.child = spawnBin(bin, args, { cwd: cwd || process.cwd(), ...(env ? { env: { ...safeEnv(bin.keep), ...env } } : {}) });
    this.nextId = 1;
    this.pending = new Map();
    this.onNotify = () => {};
    this.onRequest = (msg) => this.respondError(msg.id, -32601, `method not supported: ${msg.method}`);
    this.stderr = '';
    this.exited = new Promise((resolve) => this.child.on('exit', (code) => resolve(code)));
    let stdinBroken = false;
    const onStdinBroken = (why) => {
      if (this.closed || stdinBroken) return;
      stdinBroken = true;
      this.rejectPending(new Error(why));
    };
    this.child.stdin?.on('error', (err) => onStdinBroken(`${label} stdin error: ${err?.message || err}`));
    this.child.stdin?.on('close', () => onStdinBroken(`${label} stdin closed`));
    this.child.stdout?.on('error', (err) => onStdinBroken(`${label} stdout error: ${err?.message || err}`));
    this.child.stderr?.on('error', () => {});
    this.child.on('error', (err) => this.rejectPending(err));
    this.child.stderr.on('data', (d) => (this.stderr = (this.stderr + d).slice(-4000)));
    this.exited.then((code) => {
      this.rejectPending(new Error(`${label} exited (${code}) ${this.tail()}`.trim()));
    });
    // agents may log plain text on stdout: anything that is not JSON is ignored
    readJsonLines(this.child.stdout, (msg) => {
      if (!msg || typeof msg !== 'object') return;
      if (msg.method && msg.id != null) this.onRequest(msg);
      else if (msg.method) this.onNotify(msg);
      else if (msg.id != null && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) p.reject(Object.assign(new Error(msg.error.message || `${label} error`), { code: msg.error.code, data: msg.error.data }));
        else p.resolve(msg.result || {});
      }
    }, () => {});
  }

  rejectPending(err) {
    const entries = [...this.pending.values()];
    this.pending.clear();
    for (const p of entries) {
      if (p.timer) clearTimeout(p.timer);
      p.reject(err);
    }
  }

  tail() {
    return this.stderr.trim().split('\n').slice(-2).join(' ');
  }

  write(obj) {
    if (this.closed || !canWriteStdin(this.child.stdin)) return false;
    try {
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...obj })}\n`);
      return true;
    } catch {
      return false;
    }
  }

  // timeout 0 = wait as long as it takes (a prompt runs until the agent is done)
  request(method, params, timeout = 60000) {
    if (this.closed || !canWriteStdin(this.child.stdin)) {
      return Promise.reject(new Error(`${this.label} stdin is closed`));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = timeout > 0 ? setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${this.label}: ${method} timed out`));
      }, timeout) : null;
      this.pending.set(id, {
        timer,
        resolve: (r) => (clearTimeout(timer), resolve(r)),
        reject: (e) => (clearTimeout(timer), reject(e)),
      });
      if (!this.write({ id, method, params: params || {} })) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new Error(`${this.label} stdin is closed`));
      }
    });
  }

  notify(method, params) {
    this.write({ method, params: params || {} });
  }

  respond(id, result) {
    this.write({ id, result });
  }

  respondError(id, code, message) {
    this.write({ id, error: { code, message } });
  }

  // elicitation: this client answers elicitation/create with a choice card (runAcpTurn: a turn that can show one, for
  // an agent that asks that way: Antigravity's ask_question). Said only then: an agent that sees it may send them
  initialize({ elicitation = false } = {}) {
    return this.request('initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false, ...(elicitation ? { elicitation: { form: {} } } : {}) }, clientInfo: CLIENT_INFO }, 60000);
  }

  close() {
    this.closed = true;
    this.rejectPending(new Error(`${this.label} closed`));
    try {
      if (this.child.stdin && !this.child.stdin.writableEnded && !this.child.stdin.destroyed) this.child.stdin.end();
    } catch {
      /* gone */
    }
    // a STOP's tree stop (proc-tree.js) ends the process if it stays: a kill of this process alone would cut its
    // commands off from it first
    if (this.stopping) return;
    const t = setTimeout(() => {
      try {
        this.child.kill();
      } catch {
        /* gone */
      }
    }, 1500);
    this.exited.then(() => clearTimeout(t));
  }
}

const looksLikeAuth = (err) => err && (err.code === -32000 || /auth|login|sign.?in|credential/i.test(String(err.message || '')));

// a Windows network path (\\server\share\…, \\wsl.localhost\Ubuntu\…, \\wsl$\…)
export const isUncPath = (p) => /^(\\\\|\/\/)[^\\/]/.test(String(p || ''));

// the folder the agent's process starts in: the work folder, except for an agent whose list line says localCwd
// (Antigravity) when the work folder is a network path. agy 1.5.25 started in \\wsl.localhost\Ubuntu\… answers
// session/new with -32000 "Authentication required" although it is signed in; started in a local folder it opens
// the same \\wsl.localhost path given as session/new's cwd (checked 2026-12-07, no model call). The local folder is
// the session's scratch folder (Crunch Code's own), else the OS temp folder
export function processCwd(cfg, workspace, scratch = null) {
  if (!cfg || !cfg.localCwd || !isUncPath(workspace)) return workspace;
  return scratch && !isUncPath(scratch) && fs.existsSync(scratch) ? scratch : os.tmpdir();
}

// a session that did not open with what looks like a sign-in error (-32000 or words like "auth"), for an agent
// Crunch Code cannot sign in itself (a trial agent: authPrefer is empty). -32000 is JSON-RPC's code for any server
// error, so the agent's own words go to the screen. Only when its session list asks for a sign-in too is it
// called "not signed in" (with the guidance to sign in from OPTIONS → MODELS)
export async function openError(peer, label, err, workspace) {
  const said = `"${String((err && err.message) || err).slice(0, 300)}"${err && err.code != null ? ` (code ${err.code})` : ''}`;
  let signedIn = null; // null: the agent has no session list, or it failed for another reason
  try {
    await peer.request('session/list', {}, 20000);
    signedIn = true;
  } catch (e) {
    if (looksLikeAuth(e)) signedIn = false;
  }
  if (signedIn === false) return Object.assign(new Error(`${label}: not signed in (sign in from OPTIONS → MODELS). It said ${said}`), { code: err && err.code, signIn: true });
  return Object.assign(new Error(`${label} did not open the session. It said ${said}${signedIn ? ', but it is signed in (its session list answers), so the cause is something else' : ''}. Work folder: ${workspace}`), { code: err && err.code });
}

// sign in with a non-interactive method the agent offers (a cached login, an API key in the env).
// Methods that would open a browser are never started from here: the user signs in from OPTIONS.
export async function authenticate(peer, authMethods, prefer) {
  const ids = (authMethods || []).map((m) => m.id);
  const pick = prefer.find((id) => ids.includes(id));
  if (!pick) throw new Error(`${peer.label}: not signed in (sign in from OPTIONS → MODELS)`);
  await peer.request('authenticate', { methodId: pick, _meta: { headless: true } }, 60000);
  return pick;
}

const blockText = (b) => (b && b.type === 'text' ? String(b.text || '') : '');
// a /compact typed as the prompt (the same words as server/skills/command.js compactCommand)
const COMPACT = /^\s*\/compact(?:[ \t]+|\r?\n|$)/;
// what a crunch-sh or crunch-mouse command its guard refused answers with (server/sh/gate.js, server/computer-use-mcp.js)
export const SH_REFUSED = /The user denied (this action|starting this session)|was denied by the user|Crunch Code stopped this action|Crunch Code refused (this command|crunch-mouse\/)/;

// READ (the session's mode at the start of the turn): what an ACP agent can do, said with the prompt. Its permission
// requests for commands that only read inside these folders are let through (server/approvals.js readsInsideOnly)
export function readModeWords({ workspace, scratch = null, crunchSh = false }) {
  return [
    'This session is in READ mode (Crunch Code). You may only look:',
    `- Commands that only read inside the work folder (${workspace})${scratch ? ` or the scratch folder (${scratch})` : ''} run: list, search and show files, for example ls, find, grep, rg, cat, head, tail, wc, sed -n '1,40p', git status / log / diff / show, Get-ChildItem, Select-String, Get-Content. Write their paths inside those folders (relative paths are fine); a path outside, ~, .., a variable ($HOME, $env:…, %VAR%) or a redirect into a file makes Crunch Code refuse the command.${crunchSh ? ' The crunch-sh MCP tool `run` takes the same commands.' : ''}`,
    '- Anything that writes, moves or deletes a file, installs something or runs another program is refused.',
    '- When an action is refused, do not stop silently: say in your reply what you could not do and why, and answer with what you could read.',
  ].join('\n');
}

// the end of a turn with no reply at all → the error words that say why, or null. refused: the actions refused this
// turn; tools: how many tool calls it made
export function silentEnd({ label, text, refused = [], tools = 0, read = false }) {
  if (String(text || '').trim()) return null;
  if (refused.length) {
    const list = refused.slice(0, 3).map((r) => `${r.tool} ${String(r.target || '').replace(/\s+/g, ' ').slice(0, 120)}`).join('; ');
    return `${label} ended its turn without a reply after Crunch Code refused ${refused.length} of its action${refused.length > 1 ? 's' : ''} (${list}${refused.length > 3 ? '; …' : ''}).${read ? ' The session is in READ mode: only commands that read inside the work folder and its scratch folder run.' : ''} Nothing else was done.`;
  }
  if (!tools) return `${label} ended its turn without a reply and without doing anything.`;
  return null;
}

const contentBlockText = (b) => blockText(b) || (b && b.type === 'resource_link' && b.uri ? String(b.uri) : '');

function contentOut(content) {
  const out = [];
  for (const c of content || []) {
    if (!c) continue;
    if (c.type === 'content') {
      const t = contentBlockText(c.content);
      if (t) out.push(t);
    } else if (c.type === 'diff') {
      // one of the app's key files: the path only (its text is the file's)
      out.push(c.path && keyShapeOf(path.resolve(String(c.path))) ? `── ${c.path}\n(not shown: a key file)` : `── ${c.path || ''}\n${String(c.newText || '').slice(0, 1500)}`);
    }
  }
  return out.join('\n');
}

export function formatAcpToolOutput(content, rawOutput) {
  const cOut = contentOut(content);
  let raw = '';
  if (typeof rawOutput === 'string') {
    raw = rawOutput;
  } else if (rawOutput != null) {
    const isMcpResult = typeof rawOutput === 'object' &&
      [Object.prototype, null].includes(Object.getPrototypeOf(rawOutput)) &&
      Array.isArray(rawOutput.content) &&
      Object.keys(rawOutput).every((key) => ['content', 'isError', '_meta'].includes(key)) &&
      rawOutput.content.every((block) => ['text', 'image', 'resource_link'].includes(block?.type));
    raw = isMcpResult
      ? rawOutput.content.map(contentBlockText).filter(Boolean).join('\n')
      : JSON.stringify(rawOutput, null, 1);
  }
  if (cOut && raw) {
    const a = cOut.trim();
    const b = raw.trim();
    const prefix = 'Encountered error in tool execution: ';
    if (a === b || a === prefix + b) return cOut.slice(0, 4000);
    if (b === prefix + a) return raw.slice(0, 4000);
  }
  return [cOut, raw].filter(Boolean).join('\n').slice(0, 4000);
}

const WRITE_KINDS = new Set(['edit', 'write', 'delete', 'move']);
const KIND_NAME = { read: 'read_file', write: 'write_file', edit: 'edit_file', delete: 'delete_file', move: 'move_file', search: 'search', execute: 'shell', fetch: 'web_fetch', think: 'think' };
function toolName(u) {
  if (KIND_NAME[u.kind]) return KIND_NAME[u.kind];
  // an MCP tool through Grok's use_tool: its own name ("<server>__<tool>"), not "use_tool"
  if (u.rawInput && typeof u.rawInput.tool_name === 'string' && u.rawInput.tool_name) return u.rawInput.tool_name.slice(0, 64);
  const title = String(u.title || '').trim();
  if (/^image[_ ]?gen|generate.?image|imagine/i.test(title)) return 'image_gen';
  const word = (title.match(/^[A-Za-z][\w.-]{0,30}/) || [''])[0];
  return word ? word.toLowerCase() : 'tool';
}
function toolArgs(u) {
  const raw = u.rawInput && typeof u.rawInput === 'object' ? { ...u.rawInput } : {};
  if (u.title && !raw.title) raw.title = String(u.title);
  const loc = (u.locations || []).find((l) => l && l.path);
  if (loc && !raw.path && !raw.file_path) raw.path = String(loc.path);
  return raw;
}

// what an ACP agent can do for the prohibitions (server/prohibitions.js): it asks only for the tools it wants
// permission for (no hook for reads), an answer carries no words, and our words go with every prompt.
// Not a backstage model (server/backstage.js): no JSON schema for its answer, and its read tools can't be turned off.
// Skills (server/skills/): ACP has no way to hand them over, so they go in the words with each prompt ('text')
// Instructions sent while a turn runs (steer): ACP has no way to add one. session/prompt answers only when the turn
// ends, and the only message a client sends into a running turn is the session/cancel notification (the stable
// schema's client → agent methods: initialize, authenticate, logout, session/new, load, resume, list, close, delete,
// prompt, set_mode, set_config_option, and session/cancel; agentclientprotocol.com, checked 2026-12). So steer: false,
// and such an instruction waits for the next turn (sessions.js). Grok Build 1.0.100 too: a second session/prompt
// waits in its own queue and runs as the next turn; its steering is on its background-service route only (grok.js).
// Antigravity 1.5.23 takes a second session/prompt into the running turn: its line in acp-list.js says works 'steer',
// and acp-agents.js sets steer: true for it (runAcpTurn cfg.steer)
export const CAPS = { preToolHook: false, reasons: false, instructionsEachTurn: true, structured: 'text', toolsOff: false, skills: 'text', steer: false, acp: true };

function parseJsonObj(v) {
  if (v && typeof v === 'object' && !Array.isArray(v)) return v;
  if (typeof v === 'string' && v.trim().startsWith('{')) {
    try {
      const p = JSON.parse(v);
      return p && typeof p === 'object' && !Array.isArray(p) ? p : null;
    } catch {
      return null;
    }
  }
  return null;
}

// an MCP call's arguments:
// - Antigravity lazy `call_mcp_tool` wrapper `{ ServerName, ToolName, Arguments }` (unwraps `Arguments` / `arguments`)
// - Grok's `rawInput.tool_input`
// - else `rawInput` without the agent's own wrapper/summary keys (`toolSummary`, `tool_name`, `toolName`, etc.)
export function equipArgs(raw, title = '') {
  const obj = parseJsonObj(raw) || {};
  const nested = parseJsonObj(obj.tool_input) || obj;
  const innerArgs = parseJsonObj(nested.Arguments ?? nested.arguments);
  const named = (v) => v.ServerName || v.serverName || v.server_name || v.ToolName || v.toolName || v.server;
  if (innerArgs && named(nested)) return innerArgs;
  // Some call_mcp_tool peers put the whole MCP wrapper in arguments.
  if (innerArgs && named(innerArgs) && /^(?:run\s+)?call_mcp_tool$/i.test(String(obj.tool_name || obj.name || title).trim())) {
    const args = parseJsonObj(innerArgs.Arguments ?? innerArgs.arguments);
    if (args) return args;
  }
  if (obj.tool_input && typeof obj.tool_input === 'object') return obj.tool_input;
  return Object.fromEntries(
    Object.entries(obj).filter(
      ([k]) => !['toolSummary', 'tool_name', 'toolName', 'ServerName', 'serverName', 'server_name', 'ToolName'].includes(k),
    ),
  );
}

// An initial tool_call can arrive before the MCP server and tool name.
// Show only the unwrapped input, since titles and summaries can echo it.
export function earlyMouseArgs(raw, mouse) {
  let args = parseJsonObj(raw);
  for (let depth = 0; args && depth < 4; depth++) {
    const inner = parseJsonObj(args.tool_input ?? args.Arguments ?? args.arguments);
    if (!inner) break;
    args = { ...inner, window_id: inner.window_id ?? args.window_id, sensitive: inner.sensitive === true || args.sensitive === true };
  }
  if (!args || !(args.sensitive === true || args.window_id ||
      (Array.isArray(args.actions) && args.actions.some(s => s?.sensitive === true)))) return null;
  const { window_id, sensitive, text, key, value, action, actions } = args;
  const input = { window_id, sensitive, text, key, value, action, actions };
  return mouse?.sanitize?.(null, input) ?? sanitizeToolCallArgs(null, input);
}

// Lazy MCP peers may encode the empty permission input as a JSON string too.
const hasNonEmptyRawInput = (raw) =>
  raw != null && (typeof raw === 'string' ? !/^(?:\{\s*\})?$/.test(raw.trim()) : typeof raw === 'object' && Object.keys(raw).length > 0);

// a session's config options (ACP session/new and session/load answer configOptions: [{ id, category?, currentValue,
// options: [{ value } | { group, options: [...] }] }]): the option of a category ('model', 'mode') and its values
function configOption(list, category) {
  const o = (Array.isArray(list) ? list : []).find((x) => x && (x.category === category || x.id === category));
  if (!o) return null;
  const values = [];
  const walk = (arr) => {
    for (const v of Array.isArray(arr) ? arr : []) {
      if (v && Array.isArray(v.options)) walk(v.options);
      else if (v && v.value != null) values.push(String(v.value));
    }
  };
  walk(o.options);
  return { id: String(o.id), current: o.currentValue == null ? null : String(o.currentValue), values };
}

// what a permission request is, in BOSS ENCOUNTER terms
// (a command: which shell the CLI uses is not said, so the line is read the stricter way: cmd.exe on Windows;
// the prohibitions read it both ways: op.dialect 'both')
async function describePermission(u, workspace, scratch = null) {
  const raw = u.rawInput && typeof u.rawInput === 'object' ? u.rawInput : {};
  const paths = (u.locations || []).map((l) => l && l.path).filter(Boolean);
  const diffs = (u.content || []).filter((c) => c && c.type === 'diff');
  if (u.kind === 'execute') {
    const command = String(raw.command || raw.cmd || (Array.isArray(raw.argv) ? raw.argv.join(' ') : '') || u.title || '');
    const ps = PS_LOOK.test(command);
    const details = await describeForApproval('run_command', { command }, workspace, { roots: scratch ? [scratch] : [], ...(ps ? { dialect: 'pwsh' } : {}) });
    if (details.op) details.op.dialect = ps ? 'pwsh' : 'both';
    if (raw.description) details.why = String(raw.description).slice(0, 600);
    return { tool: 'run_command', details };
  }
  if (WRITE_KINDS.has(u.kind)) {
    // one file named twice (Antigravity 1.5.23: its location as C:/…/hello.txt, its diff as C:\…\hello.txt) is one target
    const seen = new Map();
    for (const p of [...paths, ...[raw.path, raw.file_path].filter(Boolean), ...diffs.map((d) => d.path).filter(Boolean)]) {
      const abs = path.resolve(workspace, String(p));
      const key = process.platform === 'win32' ? abs.toLowerCase() : abs;
      if (!seen.has(key)) seen.set(key, String(p));
    }
    const targets = [...seen.values()];
    const fresh = diffs.length && diffs.every((d) => !d.oldText);
    // the files it touches and, for one file, its whole new text (ACP diffs carry the full text)
    const one = diffs.length === 1 ? diffs[0] : null;
    const change = one && typeof one.newText === 'string' ? { type: 'whole', before: typeof one.oldText === 'string' ? one.oldText : null, after: one.newText } : { type: 'diff', text: diffs.map((d) => `── ${d.path}\n${String(d.newText || '')}`).join('\n').slice(0, 16000) };
    return {
      tool: fresh ? 'write_file' : 'edit_file',
      details: {
        target: targets.join(', ') || String(u.title || '(files)'),
        preview: diffs.map((d) => `── ${d.path}\n${String(d.newText || '').slice(0, 1500)}`).join('\n').slice(0, 2400) || String(u.title || ''),
        note: u.kind === 'delete' ? 'delete' : u.kind === 'move' ? 'move' : targets.length > 1 ? `${targets.length} files` : '',
        risk: u.kind === 'delete' ? 'high' : 'low',
        op: { kind: 'write', paths: targets.map((p) => path.resolve(workspace, String(p))), cwd: workspace, change },
      },
    };
  }
  return {
    tool: toolName(u),
    details: { target: String(u.title || toolName(u)), preview: JSON.stringify(raw, null, 1).slice(0, 1200), note: u.kind || '', risk: u.kind === 'fetch' ? 'medium' : 'low' },
  };
}

// the earlier conversation, for an agent that cannot load its old session
function historyText(messages) {
  const lines = [];
  for (const m of messages.slice(0, -1)) {
    if (m._kind) continue;
    const text = contentText(m.content).trim();
    if (!text) continue;
    lines.push(`${m.role === 'user' ? 'User' : 'Assistant'}: ${text.length > 1200 ? `${text.slice(0, 1199)}…` : text}`);
  }
  const all = lines.join('\n\n');
  return all.length > 8000 ? `…\n${all.slice(-8000)}` : all;
}

// A transport can reject or resolve with "cancelled". Neither outcome
// proves that an automatic message was unread. Only user input can retry.
export function sendAcpSteers({ inbox, previous, send, ended, close, emit }) {
  const got = inbox.take({ pending: true }).filter(beginSteer);
  if (!got.length) return previous;
  const read = (items) => {
    if (items.length) emit({ type: 'steer.read', ids: items.map((it) => it.id) });
  };
  let p;
  try {
    p = send(got);
  } catch (err) {
    p = Promise.reject(err);
  }
  read(got.filter((it) => !isNotice(it)));
  return p.then((result) => {
    const accepted = !ended() && !!result?.stopReason && result.stopReason !== 'cancelled';
    const notices = got.filter((it) => settleSteer(it, accepted));
    if (accepted) read(notices);
    return result;
  }, (err) => {
    for (const it of got) settleSteer(it);
    if (ended()) throw err;
    close();
    returnSteers(inbox, got);
    return previous;
  });
}

function toPrompt(content, { images }) {
  const blocks = [];
  const texts = [];
  for (const p of Array.isArray(content) ? content : [{ type: 'text', text: String(content || '') }]) {
    if (p && p.type === 'image_url') {
      const m = String((p.image_url && p.image_url.url) || '').match(/^data:(image\/[\w.+-]+);base64,(.+)$/);
      if (m && images) blocks.push({ type: 'image', mimeType: m[1], data: m[2] });
    } else if (p && p.type === 'text') texts.push(String(p.text || ''));
  }
  return [...blocks, { type: 'text', text: texts.join('\n') }];
}

// cfg: { id, label, bin(), args({model, effort}), authPrefer() → [method ids] (empty: Crunch Code never signs it in;
//        a session that does not open is told with the agent's own words, openError),
//        localCwd: true when the agent's process must start in a local folder for a network work folder (processCwd),
//        mode: the agent's own permission modes to pin, the first one it offers (the trial agents of acp-list.js:
//        Antigravity 'default'), through its 'mode' config option or session/set_mode,
//        mcp: true when the agent takes the session's equipment as MCP servers in session/new (Grok, Gemini),
//        mcpTool(update) → { server, tool } of an MCP call, or null; holdPending: see `held` below (Gemini),
//        limits(peer, { reached }) → 'limit' events from the plan's usage, read beside the prompt (Grok Build),
//        limitError: a prompt error that names a used-up plan (its windows then count as reached),
//        steer: true when the agent takes a second session/prompt during a turn (Antigravity 1.5.23: it answers the
//        prompt before at once and reads the new words before its next model call; see `steering` below),
//        compact: true when the agent runs its own /compact command from a prompt (Antigravity 1.5.23) }
// runTurn({ messages, emit, signal, approve, workspace, model, effort, appendSystemPrompt, resume, onSession, equipKit })
// notice: a pending reminder (sessions.js harnessNotice) or plain text for a direct caller
// env: variables for the agent's process (a Swarm agent's ports and name)
// inbox: the instructions sent while the turn runs (sessions.js run.inbox; only when CAPS.steer), or null
// noTools: a backstage call (server/backstage.js): no skills in the words (its tools are refused when they ask)
// permission: the session's mode when the turn starts (server/approvals.js): READ adds words on what can run (readModeWords)
// ask: the session's choice cards (server/sessions.js ask → server/questions.js askUser). An agent whose list line says
// ask: 'elicitation' (cfg.ask: Antigravity) is told at initialize that this client answers elicitation/create, and its
// own question tool (ask_question) becomes a card; with no ask (a backstage call, a RAID's planner) nothing is said
export async function runAcpTurn(cfg, { messages, emit, signal, approve, workspace, model, effort, appendSystemPrompt, resume, onSession, scratch = null, notice = '', carryHistory = null, skills = true, equipKit = null, env = null, inbox = null, noTools = false, permission = null, ask = null, _listProcs = null, _abortFallbackMs = 4000 }) {
  // Some ACP clients identify the MCP server only in their permission request.
  const mouse = !noTools && cfg.mcp && cfg.mcpTool ? equipKit?.mouseHistory?.(emit, true) : null;
  emit = searchEvents(equipKit, mouse?.emit || emit);
  const canAsk = cfg.ask === 'elicitation' && typeof ask === 'function' && !noTools;
  // the actions refused this turn ({ tool, target }): a permission request answered no, or a crunch-sh command its
  // guard refused. A turn that ends with no reply after them is an error that names them (silentEnd)
  const refused = [];
  const b = cfg.bin();
  if (!b) throw new Error(`${cfg.label} is not installed`);
  const last = messages[messages.length - 1];
  // (CRUNCH_SCRATCH: the session's scratch folder, for the commands it runs; scripts/lib/cdp.mjs keeps a test
  // browser's profile there)
  // (the process starts in the work folder, except Antigravity's in a network path: processCwd; session/new still
  // gets the work folder)
  const peer = new AcpPeer(b, cfg.args({ model, effort }), { cwd: processCwd(cfg, workspace, scratch), label: cfg.label, env: env || scratch ? { ...(env || {}), ...(scratch ? { CRUNCH_SCRATCH: scratch } : {}) } : null });
  let step = 0;
  let prefillOpen = false;
  let thinkingOpen = false;
  let needStep = false;
  let sessionId = null;
  let loading = false;
  // session/prompt only returns at the end. Output or a tool request also proves the agent took
  // the prompt, even if the turn later fails. Loading a session and usage updates do not.
  let confirmNotice;
  const promptAccepted = () => {
    confirmNotice?.();
    confirmNotice = null;
  };
  let finalText = '';
  let thoughts = '';
  let cancelled = false;
  let ended = false;
  let steerOff = false; // the turn's last answer came: an instruction sent now waits for the next turn
  let offPush = () => {};
  const tools = new Map();
  // the session's equipment, for an agent that takes MCP servers (cfg.mcp). cfg.mcpTool(update) names the MCP server
  // and tool behind a call (Grok: its use_tool's tool_name "<server>__<tool>"; Gemini: the permission request's
  // _meta["gemini-cli"].mcp); such a call is shown and asked as the equipment's own tool (the RELIC WARDEN)
  const ax = cfg.mcp && equipKit && !noTools ? equipKit.acpConfig() : null;
  const hasSearch = ax && searchKitActive(equipKit);
  const privateCalls = new Map();
  const privateCall = (u) => {
    if (!hasSearch) return false;
    const previous = privateCalls.get(u.toolCallId);
    if (previous === 'named') return previous;
    const tag = searchSignal(u) || previous;
    if (tag && u.toolCallId) privateCalls.set(u.toolCallId, tag);
    return tag;
  };
  const asEquip = (u) => {
    if (!ax || !u || !cfg.mcpTool) return null;
    let x;
    try { x = cfg.mcpTool(u, ax.ids); }
    catch (err) { if (privateCall(u)) return null; throw err; }
    if (!x) return null;
    if (!ax.ids.includes(x.server) && !(x.server === 'crunch_sh' && ax.ids.includes('crunch-sh')) && !(x.server === 'crunch_search' && ax.ids.includes('crunch-search')) && !(x.server === 'crunch_mouse' && ax.ids.includes('crunch-mouse'))) return null;
    const isSearch = hasSearch && /^crunch[-_]search$/.test(x.server);
    if (isSearch && u.toolCallId) privateCalls.set(u.toolCallId, 'named');
    let eq;
    try { eq = equipKit.resolve(`${x.server}/${x.tool}`); }
    catch (err) { if (isSearch || privateCall(u)) return null; throw err; }
    if (eq?.equip && (eq.id !== x.server || eq.tool !== x.tool)) return null;
    if (eq?.searchPrivate) {
      if (u.toolCallId) privateCalls.set(u.toolCallId, 'named');
      if (!isSearch || !eq.selfGuarded || eq.tool !== x.tool || eq.full !== 'crunch-search/' + x.tool ||
          searchSignal(u) !== 'named' || !searchEnvelope(u, eq.tool)) return null;
    }
    return eq;
  };
  // the outcome guard (server/outcome.js; O5), when the session gives it: a command (kind execute, not an MCP tool)
  // gets its files looked at before (after its permission request is allowed, or, for an agent that does not ask, when
  // it is seen running) and after (tool_call_update completed / failed). A protected file changed: session/cancel, and
  // the warning waits (turn-guard.js). A crunch-sh command is looked at by its own route (server/sh/mcp.js)
  const guard = turnGuard({
    outcome: approve && approve.outcome && !noTools ? approve.outcome : null,
    signal,
    emit,
    label: cfg.label,
    stop: () => {
      if (sessionId) peer.notify('session/cancel', { sessionId });
    },
  });
  const permAsked = new Set(); // tool call ids a permission request came for
  const isCommand = (u) => u && u.kind === 'execute' && !asEquip(u);
  // an edit's files (kind edit / delete / move: its locations and diffs), noted as an edit's, not a command's, for a
  // command's window that is open while it writes (server/written.js; sessions.js notes them when its card shows, but
  // an agent may name them only later)
  const noteEdit = (u) => {
    if (!u || !WRITE_KINDS.has(u.kind)) return;
    const raw = u.rawInput && typeof u.rawInput === 'object' ? u.rawInput : {};
    const names = [...(u.locations || []).map((l) => l && l.path), ...(u.content || []).filter((c) => c && c.type === 'diff').map((c) => c.path), raw.path, raw.file_path];
    for (const p of names) if (typeof p === 'string' && p) noteWrite(path.resolve(workspace, p), { by: 'edit' });
  };
  // cfg.holdPending (Gemini): a call that waits for its permission request shows its card when that request comes,
  // because only the request says which MCP server the call is for
  const held = new Map();
  const conflicts = new Set();
  // Preserve an omitted or empty input in both pending and visible calls. Check
  // each change before overwriting the old identity, including intermediate updates.
  const mergeCall = (previous, u) => {
    const merged = { ...previous };
    for (const [k, v] of Object.entries(u)) {
      if (v == null || k === 'sessionUpdate') continue;
      if (k === 'rawInput' && !hasNonEmptyRawInput(v) && hasNonEmptyRawInput(previous?.rawInput)) continue;
      merged[k] = v;
    }
    if (privateCall(merged) && previous) {
      const eq = asEquip(merged);
      const lookup = !eq && ordinaryLookup(merged);
      if ((eq?.searchPrivate && !searchEnvelope(previous, eq.tool)) ||
          (eq?.equip && !equipmentLookup(previous, eq, true)) ||
          (lookup && ordinaryLookup(previous) !== lookup)) conflicts.add(u.toolCallId);
    }
    return merged;
  };
  // the plan's usage beside the turn (cfg.limits): a window 90 % used or more is told once per turn, as Claude Code's
  // rate_limit_event is (a 'limit' event: ARENA, QUEST LOG, toast, and the RAID's holds through usage.js noteLimit)
  const told = new Set();
  const tellLimits = (evs) => {
    for (const ev of evs || []) {
      const k = `${ev.minutes}|${ev.scope}|${ev.level}`;
      if (ended || told.has(k)) continue;
      told.add(k);
      emit(ev);
    }
  };

  const startStep = (label, tokens) => {
    step++;
    emit({ type: 'step.start', step });
    emit({ type: 'prefill.start', segments: [{ label, tokens: Math.max(1, tokens), cached: false }] });
    prefillOpen = true;
  };
  const endPrefill = () => {
    if (needStep) {
      needStep = false;
      emit({ type: 'step.end', step });
      startStep('RESULTS', 1);
    }
    if (!prefillOpen) return;
    prefillOpen = false;
    emit({ type: 'prefill.end' });
  };
  const closeThinking = () => {
    if (!thinkingOpen) return;
    thinkingOpen = false;
    emit({ type: 'thinking.end' });
  };
  const openTool = (u) => {
    const t = { ...u, done: false };
    tools.set(u.toolCallId, t);
    endPrefill();
    closeThinking();
    const eq = asEquip(t);
    const privacy = privateCall(t);
    if (!privacy && eq?.id === 'crunch-mouse') mouse?.note(t.toolCallId, eq, equipArgs(t.rawInput, t.title).window_id);
    if (privacy && (conflicts.has(u.toolCallId) || !(privacy === 'ambiguous' && equipmentLookup(t, eq)))) {
      const lookup = privacy === 'ambiguous' && ordinaryLookup(t);
      emit({ type: 'tool.call', id: u.toolCallId, name: eq?.searchPrivate ? eq.full : lookup || 'crunch-search/tool', args: '{}' });
      return t;
    }
    if (eq) {
      emit({ type: 'tool.call', id: u.toolCallId, name: eq.full, args: privacy ? '{}' : JSON.stringify(shownEquipmentArgs(mouse, eq, equipArgs(t.rawInput, t.title))), equip: eq.equip, card: eq.card });
      return t;
    }
    let shownArgs = earlyMouseArgs(t.rawInput, mouse) ?? toolArgs(t);
    if (WRITE_KINDS.has(t.kind)) {
      // ACP peers also send oldText/newText or include the text in the title.
      const targets = [shownArgs.file_path, shownArgs.path, ...(t.locations || []).map(l => l?.path),
        ...(t.content || []).filter(c => c?.type === 'diff').map(c => c.path)];
      for (const file of targets) {
        const safe = hideKeyArgs(file, shownArgs, workspace);
        if (safe !== shownArgs) {
          shownArgs = { path: file, content: '(not shown: a key file)' };
          break;
        }
      }
    }
    emit({ type: 'tool.call', id: u.toolCallId, name: toolName(t), args: JSON.stringify(shownArgs) });
    return t;
  };
  const closeTool = (t) => {
    if (t.done) return;
    t.done = true;
    const ok = t.status === 'completed';
    if (privateCall(t)) {
      emit({ type: 'tool.result', id: t.toolCallId, ok, summary: ok ? 'done' : 'failed', output: '' });
      needStep = true;
      return;
    }
    const text = t.content?.[0]?.content?.text ?? t.rawOutput?.content?.[0]?.text ?? t.rawOutput;
    const record = mouse?.result(t.toolCallId, ok, text,
      (t.rawOutput == null || t.rawOutput === text) && (!t.content?.length ||
        (t.content.length === 1 && t.content[0]?.content?.type === 'text')));
    if (record) {
      emit(record);
      needStep = true;
      return;
    }
    const output = formatAcpToolOutput(t.content, t.rawOutput);
    // a picture the tool made (image generation reports where it saved the file): shown in the LOG
    const images = ok ? [...new Set((output.match(IMAGE_FILE) || []).map((p) => p.trim()))].slice(0, 8) : [];
    // a picture the tool handed back itself (an image content block): kept for the LOG (tool-images.js)
    const kept = keepToolImages((t.content || []).filter((c) => c && c.type === 'content' && c.content && c.content.type === 'image' && typeof c.content.data === 'string').map((c) => ({ mime: c.content.mimeType, data: c.content.data })));
    const pics = { images: [...images, ...kept.images], over: kept.over };
    emit({ type: 'tool.result', id: t.toolCallId, ok, summary: ok ? String(t.title || 'done').slice(0, 80) : t.status === 'failed' ? 'failed' : String(t.status || 'done'), output, ...imageFields(pics) });
    // a crunch-sh command its own guard refused (POST /api/sh/mcp answers with these words; the ACP request itself
    // was let through: selfGuarded) counts as a refused action
    const eq = asEquip(t);
    if (eq && eq.selfGuarded && SH_REFUSED.test(output)) refused.push({ tool: eq.full, target: String(equipArgs(t.rawInput, t.title).cmd || t.title || '').slice(0, 200) });
    needStep = true;
  };

  // the agent's own compaction (Grok Build's extension notification, see the top): one CRUNCH line
  let crunchN = 0;
  let crunchId = null;
  let ctxUsed = null;
  let ctxSize = null;
  const onCompact = (u) => {
    const n = (a, b) => (u[a] != null ? u[a] : u[b]);
    switch (u.sessionUpdate) {
      case 'auto_compact_started':
        crunchId = `ax${++crunchN}`;
        emit(crunchEvent({ id: crunchId, phase: 'start', by: cfg.label, before: n('tokens_used', 'tokensUsed'), limit: n('context_window', 'contextWindow') }));
        break;
      case 'auto_compact_completed':
        emit(crunchEvent({ id: crunchId || `ax${++crunchN}`, phase: 'done', by: cfg.label, trigger: 'auto', before: n('tokens_before', 'tokensBefore'), after: n('tokens_after', 'tokensAfter'), ms: n('elapsed_ms', 'elapsedMs') }));
        crunchId = null;
        break;
      case 'auto_compact_failed':
      case 'auto_compact_cancelled': {
        const why = n('error', 'message') || n('reason', 'detail');
        emit(crunchEvent({ id: crunchId || `ax${++crunchN}`, phase: 'failed', by: cfg.label, reason: u.sessionUpdate === 'auto_compact_cancelled' ? 'cancelled' : typeof why === 'string' ? why : (why && why.message) || 'failed' }));
        crunchId = null;
        break;
      }
      default:
        break;
    }
  };
  peer.onNotify = (msg) => {
    if (/^_?x\.ai\/session_notification$/.test(msg.method || '') && !loading) {
      const p = msg.params || {};
      const u = p.update && typeof p.update === 'object' ? p.update : p;
      if (u && typeof u.sessionUpdate === 'string') onCompact(u);
      return;
    }
    const u = (msg.params && msg.params.update) || {};
    // how full the conversation is: usage_update { used, size } after each model call, and once more when a session
    // is loaded (Antigravity 1.5.23). Read for a /compact line (below)
    if (msg.method === 'session/update' && u.sessionUpdate === 'usage_update') {
      if (Number.isFinite(Number(u.used))) ctxUsed = Number(u.used);
      if (Number.isFinite(Number(u.size))) ctxSize = Number(u.size);
    }
    if (msg.method !== 'session/update' || loading) return; // a loaded session replays its history first
    if (confirmNotice && ['agent_message_chunk', 'agent_thought_chunk', 'tool_call', 'tool_call_update', 'plan'].includes(u.sessionUpdate)) promptAccepted();
    switch (u.sessionUpdate) {
      case 'agent_message_chunk': {
        const text = blockText(u.content);
        if (!text) break;
        endPrefill();
        closeThinking();
        finalText += text;
        emit({ type: 'text.delta', text });
        break;
      }
      case 'agent_thought_chunk': {
        const text = blockText(u.content);
        if (!text) break;
        endPrefill();
        thinkingOpen = true;
        thoughts += text;
        emit({ type: 'thinking.delta', text });
        break;
      }
      case 'tool_call':
      case 'tool_call_update': {
        if (!u.toolCallId) break;
        const current = tools.get(u.toolCallId);
        const merged = mergeCall(current || held.get(u.toolCallId), u);
        if (cfg.holdPending && !current && u.status === 'pending') {
          held.set(u.toolCallId, merged);
          break;
        }
        const t = current ? merged : openTool(merged);
        if (current) tools.set(u.toolCallId, t);
        held.delete(u.toolCallId);
        // the outcome guard: a command seen running that no permission request came for (an agent that runs it
        // without asking) gets its window now, once (a fast command may have written before it)
        if (guard && t.status === 'in_progress' && isCommand(t) && !permAsked.has(u.toolCallId)) {
          const details = privateCall(t) ? Promise.resolve({ target: 'crunch-search/tool' }) : describePermission(t, workspace, scratch).then((d) => d.details);
          guard.start(u.toolCallId, details);
        }
        if (t.status === 'completed' || t.status === 'failed') {
          if (t.status === 'completed') noteEdit(t);
          // what the command changed, looked at beside the turn (turn-guard.js)
          if (guard && guard.has(u.toolCallId)) guard.after(u.toolCallId);
          closeTool(t);
        }
        break;
      }
      default:
        break;
    }
  };

  // the agent's own question tool (Antigravity's ask_question) as a choice card: elicitation/create → the card →
  // { action, content } (server/questions.js elicitationQuestions, elicitationResult). Without a card to show (canAsk
  // false: it was never told this client answers them) it is declined, and the agent asks in its reply instead
  let tellNow = null; // (set once the prompt is out: words for the running turn, for an agent that takes them)
  const answerElicitation = async (msg) => {
    const asked = canAsk ? elicitationQuestions(msg.params) : null;
    if (!asked) return peer.respond(msg.id, { action: 'decline' });
    endPrefill();
    closeThinking();
    let answer;
    try {
      answer = await ask({ id: `elicit-${msg.id}`, source: cfg.id, title: asked.title, questions: asked.questions, signal });
    } catch {
      answer = { how: 'aborted' };
    }
    const result = elicitationResult(asked, answer);
    peer.respond(msg.id, result);
    // the user wrote in the input box instead, and no question of the card takes free text: the words go to the turn
    if (answer && answer.how === 'chat' && result.action === 'decline' && tellNow) tellNow(`The user answered your question in the chat instead of on the card: ${answer.text}`);
  };

  peer.onRequest = async (msg) => {
    if (msg.method === 'elicitation/create' || msg.method === 'session/request_permission') promptAccepted();
    if (msg.method === 'elicitation/create') return answerElicitation(msg);
    if (msg.method !== 'session/request_permission') return peer.respondError(msg.id, -32601, `method not supported: ${msg.method}`);
    const p = msg.params || {};
    const tc = p.toolCall || {};
    const u = mergeCall(tools.get(tc.toolCallId) || held.get(tc.toolCallId), tc);
    if (held.has(tc.toolCallId) && !tools.has(tc.toolCallId)) {
      openTool(u);
      held.delete(tc.toolCallId);
    }
    if (tc.toolCallId) permAsked.add(tc.toolCallId);
    const options = Array.isArray(p.options) ? p.options : [];
    const pick = (...kinds) => {
      for (const k of kinds) {
        const o = options.find((x) => x?.kind === k);
        if (o) return o.optionId;
      }
    };
    let decision = 'deny';
    let search = privateCall(u);
    const masked = { tool: 'ACP', target: 'MCP' };
    let what = search ? masked : { tool: toolName(u), target: String(u.title || '') };
    let looked = null; // { tool, details } of a command, for the outcome guard
    let edit = null; // the files an edit writes
    try {
      const eq = asEquip(u);
      const privacy = privateCall(u);
      if (!privacy && eq?.id === 'crunch-mouse' && !tools.get(tc.toolCallId)?.done) {
        mouse?.note(tc.toolCallId, eq, equipArgs(u.rawInput, u.title).window_id);
      }
      if (eq?.searchPrivate || privacy) { search = true; what = masked; }
      const stopped = () => !tc.toolCallId || conflicts.has(tc.toolCallId) || guard?.hit || signal?.aborted;
      const canAskLookup = () => !stopped() && permission !== 'read' && approve?.mode?.() !== 'read' && !!pick('allow_once');
      const knownLookup = privacy === 'ambiguous' && equipmentLookup(u, eq);
      if (knownLookup) what = { tool: 'use_equipment', target: eq.full };
      if (eq?.searchPrivate) what = { tool: 'MCP', target: eq.full };
      if (search && stopped()) {
        what = masked;
      } else if (search && !eq?.searchPrivate && !(knownLookup && canAskLookup())) {
        // A failed Search resolver is final. A generic Read/Open/Search can still ask normally.
        // Cap FULL at ASK so READ (also a mid-request downgrade) still denies the request.
        const tool = !eq && privacy === 'ambiguous' && ordinaryLookup(u);
        if (tool) what = { tool: 'ACP', target: tool };
        if (tool && canAskLookup()) {
          const answer = await approve({ id: tc.toolCallId || `perm-${msg.id}`, tool, emit, signal,
            details: lookupDetails(tool), cap: 'ask', noAlways: true });
          if (answer === 'allow' && canAskLookup()) decision = 'allow';
        }
      } else if (eq && eq.selfGuarded) {
        // Built-in MCP endpoints apply their own checks once, including READ.
        decision = 'allow';
      } else if (guard && guard.hit) {
        // the outcome guard stopped the turn (a protected file changed): nothing more runs in it
        decision = 'deny';
        what = null;
      } else {
        const input = knownLookup ? '…' : equipArgs(u.rawInput, u.title);
        const { tool, details } = eq
          ? { tool: `use_equipment:${eq.full}`, details: { target: eq.full, preview: `${eq.full}\n${JSON.stringify(shownEquipmentArgs(mouse, eq, input), null, 2)}`.slice(0, 2000), risk: 'medium', equip: eq.equip } }
          : await describePermission(u, workspace, scratch);
        if (!knownLookup) what = { tool, target: String((details && details.target) || what.target) };
        decision = await approve({ id: tc.toolCallId || `perm-${msg.id}`, tool, emit, signal, details });
        if (knownLookup && !canAskLookup()) decision = 'deny';
        if (!eq && tool === 'run_command') looked = { tool, details };
        else if (!eq && details && details.op && details.op.kind === 'write') edit = details.op.paths || [];
      }
    } catch {
      decision = 'deny';
    }
    if (guard && guard.hit && decision !== 'deny' && looked) decision = 'deny'; // (stopped while it was asked)
    // the command runs right after this answer: its files before it (the outcome guard; one that writes nothing gets no
    // window). Taken now, after the user's answer (which may have taken minutes). Refused: a window opened when the call
    // was seen running is closed
    if (guard && looked && tc.toolCallId) {
      if (decision === 'deny') guard.drop(tc.toolCallId);
      else await guard.before(tc.toolCallId, looked);
    }
    // an edit writes right after this answer: its files are an edit's, not a command's
    if (edit && decision !== 'deny') for (const f of edit) noteWrite(f, { by: 'edit' });
    // allowed by ALWAYS is answered "allow once": the CLI's own "always" can be wider (a whole program, every
    // edit) and would stop it from asking, past our list and the prohibitions; our list decides the next one
    if (decision === 'always') decision = 'allow';
    const optionId = search ? pick(decision === 'allow' ? 'allow_once' : 'reject_once') :
      decision === 'allow' ? pick('allow_once', 'allow_always') : pick('reject_once', 'reject_always');
    // A missing one-time option cancels the call too. Never retain untrusted titles for private calls.
    if ((decision !== 'allow' || !optionId) && !cancelled && what) refused.push(what);
    peer.respond(msg.id, { outcome: optionId ? { outcome: 'selected', optionId } : { outcome: 'cancelled' } });
  };

  // STOP: the processes under the agent (one per turn: no other session's) are listed, the agent gets session/cancel,
  // and when it has exited (its stdin closed 4 s on, or the turn ended), or 6 s on, whatever of them still runs is
  // stopped (proc-tree.js)
  let politeSent = false;
  let politeReady = false;
  let abortTimer = null;
  const sendPolite = () => {
    if (politeSent || !sessionId) return;
    politeSent = true;
    peer.notify('session/cancel', { sessionId });
  };
  const onAbort = () => {
    cancelled = true;
    peer.stopping = stopTurnTree(peer.child, {
      graceMs: 6000,
      polite: () => {
        politeReady = true;
        sendPolite();
        if (!peer.closed) {
          clearTimeout(abortTimer);
          abortTimer = setTimeout(() => {
            sendPolite();
            peer.close();
          }, _abortFallbackMs);
        }
      },
      ...(_listProcs ? { list: _listProcs } : {}),
    });
  };
  if (signal) signal.addEventListener('abort', onAbort, { once: true });

  try {
    emit({ type: 'turn.start' });
    startStep('PROMPT', estimateTokens(contentText(last && last.content)));
    const init = await peer.initialize({ elicitation: canAsk });
    const caps = init.agentCapabilities || {};
    const authMethods = init.authMethods || [];
    const open = async () => {
      if (resume && caps.loadSession) {
        loading = true;
        try {
          const l = await peer.request('session/load', { sessionId: resume, cwd: workspace, mcpServers: ax ? ax.mcpServers : [] }, 120000);
          return { id: resume, loaded: true, models: l && l.models, config: l && l.configOptions, modes: l && l.modes };
        } catch {
          /* the old session is gone: start a new one */
        } finally {
          loading = false;
        }
      }
      const r = await peer.request('session/new', { cwd: workspace, mcpServers: ax ? ax.mcpServers : [] }, 120000);
      return { id: r.sessionId, loaded: false, models: r.models, config: r.configOptions, modes: r.modes };
    };
    let opened;
    try {
      opened = await open();
    } catch (err) {
      if (!looksLikeAuth(err) || !authMethods.length) throw err;
      // no sign-in method Crunch Code may start (a trial agent): say what the agent said (openError)
      const prefer = cfg.authPrefer();
      if (!prefer.length) throw await openError(peer, cfg.label, err, workspace);
      await authenticate(peer, authMethods, prefer);
      opened = await open();
    }
    sessionId = opened.id;
    if (politeReady) sendPolite();
    // fresh: the session asked for could not be loaded, this one is new (the prompt is read after this call)
    if (sessionId && onSession) onSession(sessionId, { fresh: !!resume && !opened.loaded });
    // the model: session/set_model when the agent lists it there (Gemini CLI, Grok Build), else its 'model' config
    // option (session/set_config_option: Antigravity, OpenCode, Kilo Code …). 'default' keeps the agent's own
    const cfgModel = configOption(opened.config, 'model');
    if (noTools && model && model !== 'default') {
      // Tool-free /btw calls must fail instead of silently answering with a different model.
      if (model !== 'auto' && opened.models && Array.isArray(opened.models.availableModels)) {
        if (opened.models.currentModelId !== model) {
          if (!opened.models.availableModels.some((m) => m.modelId === model)) {
            throw new Error(`${cfg.label}: model "${model}" is not available`);
          }
          await peer.request('session/set_model', { sessionId, modelId: model }, 30000);
        }
      } else if (cfgModel && (model !== 'auto' || cfgModel.values.includes('auto'))) {
        if (cfgModel.current !== model) {
          if (!cfgModel.values.includes(model)) {
            throw new Error(`${cfg.label}: model "${model}" is not available`);
          }
          await peer.request('session/set_config_option', { sessionId, configId: cfgModel.id, value: model }, 30000);
        }
      } else if (model !== 'auto') {
        throw new Error(`${cfg.label}: cannot verify or switch to model "${model}"`);
      }
    } else if (model && model !== 'default' && model !== 'auto' && opened.models && Array.isArray(opened.models.availableModels) && opened.models.availableModels.some((m) => m.modelId === model)) {
      await peer.request('session/set_model', { sessionId, modelId: model }, 30000).catch(() => {});
    } else if (model && model !== 'default' && cfgModel && cfgModel.values.includes(model) && cfgModel.current !== model) {
      await peer.request('session/set_config_option', { sessionId, configId: cfgModel.id, value: model }, 30000).catch(() => {});
    }
    // the agent's own permission mode, pinned (cfg.mode): it then asks before the tools it would run by itself
    if (Array.isArray(cfg.mode) && cfg.mode.length) {
      const cfgMode = configOption(opened.config, 'mode');
      const modes = opened.modes && Array.isArray(opened.modes.availableModes) ? opened.modes.availableModes.map((x) => String(x.id)) : [];
      const want = cfg.mode.find((x) => (cfgMode && cfgMode.values.includes(x)) || modes.includes(x));
      if (want && cfgMode && cfgMode.values.includes(want)) {
        if (cfgMode.current !== want) await peer.request('session/set_config_option', { sessionId, configId: cfgMode.id, value: want }, 30000).catch(() => {});
      } else if (want && opened.modes.currentModeId !== want) await peer.request('session/set_mode', { sessionId, modeId: want }, 30000).catch(() => {});
    }
    const images = !!(caps.promptCapabilities && caps.promptCapabilities.image);
    const prompt = toPrompt(last && last.content, { images });
    // /compact (cfg.compact): the agent runs its own command, which it reads only at the start of a prompt, so the
    // words go alone, as typed (no reminders, no notice). It sends no notice of its own: the CRUNCH line starts when
    // the prompt goes and is done when it is answered, with the size the conversation had (usage_update at load).
    // Never trigger compaction on noTools (/btw) turns: "/btw /compact ..." is a question, not a compaction command.
    const compacting = !noTools && !!cfg.compact && COMPACT.test(contentText(last && last.content));
    const before = [];
    // the skills, as words with the path of each SKILL.md (ACP has no way to hand them over: CAPS.skills 'text')
    const skillWords = skills !== false && !noTools && !compacting ? skillsText(workspace, { usesOf: (k) => usage.usesOf(k) }) : '';
    const appended = compacting ? '' : [appendSystemPrompt, skillWords].filter(Boolean).join('\n\n');
    if (appended) before.push({ type: 'text', text: `<system-reminder>\n${appended}\n</system-reminder>` });
    const reminder = notice?.text ?? notice;
    if (reminder && !compacting) before.push({ type: 'text', text: `<system-reminder>\n${reminder}\n</system-reminder>` });
    // READ: what it may do (only reading inside its folders), so a refused write is no surprise (readModeWords)
    if (permission === 'read' && !compacting) before.push({ type: 'text', text: `<system-reminder>\n${readModeWords({ workspace, scratch, crunchSh: !!(ax && ax.ids.includes('crunch-sh')) })}\n</system-reminder>` });
    if (!compacting) {
      const h = carryHistory ? carryHistory(opened.loaded) : !opened.loaded ? historyText(messages) : '';
      if (h) before.push({ type: 'text', text: carryHistory ? h : `<earlier-conversation>\n${h}\n</earlier-conversation>` });
    }
    if (cfg.limits) cfg.limits(peer).then(tellLimits, () => {});
    const crunch = compacting ? `ax${++crunchN}` : null;
    const ctxBefore = ctxUsed;
    if (crunch) emit(crunchEvent({ id: crunch, phase: 'start', by: cfg.label, before: ctxBefore, limit: ctxSize }));
    // instructions during the turn (cfg.steer): each goes in as one more session/prompt. The agent answers the prompt
    // before it at once and goes on (see cfg.steer), so the turn ends with the answer of the newest prompt
    const steerInbox = cfg.steer && inbox && !noTools && !compacting ? inbox : null;
    if (!steerInbox) inbox?.closeNotices?.();
    let newest = null;
    const writeSteer = () => {
      if (!steerInbox || steerOff || !newest || !steerInbox.size) return;
      if (cancelled || peer.closed || !canWriteStdin(peer.child.stdin)) return;
      newest = sendAcpSteers({
        inbox: steerInbox, previous: newest, emit,
        send: (got) => peer.request('session/prompt', { sessionId, prompt: got.flatMap((it) => toPrompt(it.content, { images })) }, 0),
        ended: () => cancelled || steerOff,
        close: () => {
          steerOff = true;
          steerInbox.closeNotices?.();
        },
      });
      newest.catch(() => {});
    };
    // words for the running turn that come from here (a choice card answered in the input box), the same way
    if (cfg.steer && !noTools && !compacting) {
      tellNow = (text) => {
        if (steerOff || !newest) return;
        const prev = newest;
        const p = peer.request('session/prompt', { sessionId, prompt: [{ type: 'text', text }] }, 0);
        newest = p.catch((err) => {
          if (cancelled || steerOff) throw err;
          return prev;
        });
        newest.catch(() => {});
      };
    }
    let res;
    try {
      if (cancelled || (signal && signal.aborted)) throw new Error('aborted');
      if (!compacting) confirmNotice = notice?.sent;
      newest = peer.request('session/prompt', { sessionId, prompt: [...before, ...prompt] }, 0);
      if (politeReady) sendPolite();
      newest.then(promptAccepted, () => {});
      if (steerInbox) {
        offPush = steerInbox.onPush(writeSteer);
        writeSteer(); // what came while the session opened
      }
      const exited = peer.exited.then((code) => {
        throw new Error(cancelled ? 'aborted' : `${cfg.label} stopped (exit ${code}) ${peer.tail()}`.trim());
      });
      exited.catch(() => {});
      for (;;) {
        const mine = newest;
        res = await Promise.race([mine, exited]);
        if (mine === newest) break; // no newer prompt went in while this one ran
      }
    } catch (err) {
      if (mouse) err = mouse.error(err);
      // a prompt refused for a used-up plan: its windows count as reached (the RAID then waits for the reset)
      // (an agent with no way to read its plan, Gemini, says only that it is used up: no reset time, so no hold)
      if (cfg.limitError && cfg.limitError.test(String((err && err.message) || ''))) {
        const evs = cfg.limits ? await cfg.limits(peer, { reached: true }).catch(() => []) : [];
        tellLimits(evs.length ? evs : [{ type: 'limit', source: cfg.id, label: cfg.label, level: 'reached', minutes: null, scope: '', usedPercent: null, resetsAt: null }]);
      }
      if (crunch) emit(crunchEvent({ id: crunch, phase: 'failed', by: cfg.label, reason: cancelled ? 'cancelled' : String((err && err.message) || err) }));
      // the outcome guard's session/cancel answered with an error: the turn ends as the guard stopped it (its LOG line
      // says why)
      if (guard && guard.hit && !cancelled) res = { stopReason: 'cancelled' };
      // stopped: an agent that did not hear its cancel is ended by the STOP (proc-tree.js), and its open prompt fails
      // with "exited": the turn was still stopped, not broken
      else throw cancelled ? new Error('aborted') : err;
    } finally {
      steerOff = true;
      steerInbox?.closeNotices?.();
    }
    // the outcome guard's looks (and a warning still waiting) end before the turn does (stopped: once its processes
    // are gone, below)
    if (guard && !(signal && signal.aborted)) await guard.settle();
    const guardStopped = !!(guard && guard.hit) && !(signal && signal.aborted);
    endPrefill();
    closeThinking();
    for (const t of tools.values()) if (!t.done) closeTool({ ...t, status: t.status || 'completed' });
    emit({ type: 'usage', prompt: estimateTokens(JSON.stringify(prompt)) + estimateTokens(appended || ''), completion: estimateTokens(finalText + thoughts), cacheHit: 0, estimated: true });
    emit({ type: 'step.end', step });
    // (cancelled by the outcome guard: no STOP; the turn ends with what the agent said)
    if ((signal && signal.aborted) || (res.stopReason === 'cancelled' && !guardStopped)) {
      if (crunch) emit(crunchEvent({ id: crunch, phase: 'failed', by: cfg.label, reason: 'cancelled' }));
      throw new Error('aborted');
    }
    ended = true;
    if (crunch) emit(crunchEvent({ id: crunch, phase: 'done', by: cfg.label, trigger: 'manual', before: ctxBefore, limit: ctxSize }));
    // no reply at all: after refused actions, or with nothing done, the turn is an error that says so (it is no
    // silent ✓); the conversation still keeps it (turn.end below)
    const silent = !compacting && !guardStopped && res.stopReason !== 'refusal' ? silentEnd({ label: cfg.label, text: finalText, refused, tools: tools.size, read: permission === 'read' }) : null;
    if (silent) emit({ type: 'error', message: silent });
    if (res.stopReason === 'refusal') emit({ type: 'error', message: `${cfg.label} refused the request` });
    else emit({ type: 'turn.end', messages: [{ role: 'assistant', content: finalText }] });
  } finally {
    ended = true;
    steerOff = true;
    offPush();
    if (signal) signal.removeEventListener('abort', onAbort);
    if (peer.stopping && peer.stopping.listed) await peer.stopping.listed;
    clearTimeout(abortTimer);
    peer.close();
    // stopped: the turn ends once what it started is gone too
    await settleStop(peer.stopping);
    // what a command changed before the turn ended another way (a STOP puts a protected file back without asking)
    if (guard) await guard.settle().catch(() => {});
  }
}

// a quick handshake for status checks: initialize, then (optionally) a silent sign-in
export async function probe(bin, args, { label, cwd, authPrefer = null } = {}) {
  const peer = new AcpPeer(bin, args, { cwd, label });
  try {
    const init = await Promise.race([peer.initialize(), peer.exited.then((c) => Promise.reject(new Error(`${label} exited (${c}) ${peer.tail()}`.trim())))]);
    let signedIn = null;
    if (authPrefer) {
      try {
        await authenticate(peer, init.authMethods || [], authPrefer);
        signedIn = true;
      } catch {
        signedIn = false;
      }
    }
    return { init, signedIn };
  } finally {
    peer.close();
  }
}
