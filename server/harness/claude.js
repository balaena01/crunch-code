// Claude Code as an external harness, driven like the Claude Agent SDK does it:
//   claude -p --input-format stream-json --output-format stream-json --verbose
//          --include-partial-messages --permission-prompt-tool stdio ...
// stdin/stdout carry one JSON object per line:
//   → {type:'control_request', request_id, request:{subtype:'initialize'|'interrupt'}}
//   → {type:'user', message:{role:'user', content}}          (one turn)
//   → {type:'user', message:{role:'user', content}, parent_tool_use_id:null, session_id}
//                                                              (an instruction sent while the turn runs: see below)
//   ← {type:'system', subtype:'init', session_id, …}
//   ← {type:'stream_event', event:{…Anthropic stream event…}}  (text / thinking deltas)
//   ← {type:'assistant'|'user', message:{content:[…]}}         (tool_use / tool_result blocks)
//   ← {type:'control_request', request:{subtype:'can_use_tool', tool_name, input, tool_use_id}}
//   → {type:'control_response', response:{subtype:'success', request_id, response:{behavior, toolUseID}}}
//   ← {type:'control_cancel_request', request_id}               (the CLI withdrew a question)
//   ← {type:'result', subtype, result, session_id, usage, is_error}
//   ← {type:'system', subtype:'session_state_changed', state}    (idle / running / requires_action)
//   ← {type:'system', subtype:'background_tasks_changed', tasks} (task_started / task_updated / task_notification)
//   ← {type:'system', subtype:'status', status:'compacting'|null, compact_result?:'success'|'failed', compact_error?,
//      compact_output_chars?}                                    (Claude Code compacts its conversation: every 30 s while
//                                                                 it works, then once with the result)
//   ← {type:'system', subtype:'compact_boundary', compact_metadata:{trigger:'auto'|'manual', pre_tokens, post_tokens?,
//      duration_ms?, messages_summarized?}}                       (the compaction is done)
//   Both read in claude.exe 2.1.318 (its SDK message schemas), without a model call. They become one CRUNCH line in
//   the LOG (server/crunch.js crunchEvent): a typed /compact goes to Claude Code as it is (trigger 'manual')
// Each turn is one process; the conversation continues with --resume <session id>. The process may outlive its
// first result (background work reports back and Claude Code goes on): see "after a result" below.
// The orchestrator adds: jsonSchema (--json-schema: the answer arrives as structured_output),
// disallowedTools (--disallowedTools: the planner / reviewer never get the write tools) and
// maxTurns (--max-turns: a worker profile's step limit).
// Claude Code asks before edits and shell commands (permission mode "default"); every such
// question becomes a BOSS ENCOUNTER, so nothing runs without the user's say.

import fs from 'node:fs';
import { beginSteer, isNotice, returnSteers, settleSteer } from '../gm/notice-steer.js';
import { searchEvents, searchKitActive, searchMcpName, searchOriginMatches } from '../search/events.js';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR } from '../settings.js';
import { resolveBin, spawnBin, runBin, readJsonLines, openTerminal } from './bin.js';
import { estimateTokens, contentText } from '../tokens.js';
import { shownEquipmentArgs } from '../computer-use-redact.js';
import { describeForApproval, safeEnv, hideKeyArgs, inDataFolder, killTree } from '../tools.js';
import { stopTurnTree, settleStop } from './proc-tree.js';
import { keepToolImages, imageFields } from '../tool-images.js';
import { linkSkills } from '../skills/links.js';
import { cleanQuestions, claudeInput } from '../questions.js';
import { crunchEvent } from '../crunch.js';
import { compactCommand, reviewCommand } from '../skills/command.js';

// the model's own "ask the user with choices" tool (checked in claude.exe 2.1.318: its permission check always
// answers "ask", so it comes as can_use_tool; the answer is the allow's updatedInput with answers keyed by the
// question's text). Where nobody can answer (a RAID worker, a Swarm agent, the desk) it is refused with these words
const ASK_TOOL = 'AskUserQuestion';
const NO_ASK = 'No one can answer questions in this turn. Decide yourself, and say in your reply which option you chose and why.';

export const ID = 'claude-code';
export const LABEL = 'Claude Code';
const BIN_ENV = 'CLAUDE_BIN'; // CRUNCH_CLAUDE_BIN
export const INSTALL_HINT = 'https://docs.claude.com/en/docs/claude-code/setup';
const bin = () => resolveBin('claude', BIN_ENV);
// --permission-prompt-tool stdio: permission questions come to us as can_use_tool (as in the Agent SDK)
const BASE_ARGS = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--permission-prompt-tool', 'stdio'];
// the PreToolUse hook registered in initialize (as the Agent SDK does): every tool call comes to us as a
// hook_callback before it runs. timeout in seconds (the user may take a while on the warning); a failed answer
// blocks the tool (onFailure)
const PRE_HOOK = 'crunch-pre';
export const HOOKS = { PreToolUse: [{ hookCallbackIds: [PRE_HOOK], timeout: 86400, onFailure: 'block' }] };
// the PostToolUse hook (the outcome guard, server/outcome.js): after a tool ran and before the model reads its result.
// Checked in claude.exe 2.1.318 without a model call: initialize takes matchers for any hook event; the answer's
// hookSpecificOutput.additionalContext reaches the model with the result (updatedToolOutput would replace it). Its
// failure lets the result go on (onFailure continue: the tool already ran). PostToolUseFailure (a tool that failed:
// a command may have changed files before it failed) takes the same answer
const POST_HOOK = 'crunch-post';
const POST_EVENTS = new Set(['PostToolUse', 'PostToolUseFailure']);
export const HOOKS_WITH_POST = { ...HOOKS, PostToolUse: [{ hookCallbackIds: [POST_HOOK], timeout: 86400, onFailure: 'continue' }], PostToolUseFailure: [{ hookCallbackIds: [POST_HOOK], timeout: 86400, onFailure: 'continue' }] };
// a command that goes on after its result (what it changes later is looked at by the outcome guard's patrol)
const runsInBackground = (name, input) => name === 'Monitor' || !!(input && input.run_in_background === true);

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

// ── the skills Claude Code sees in a folder (GUILD → SKILLS "check"), from the same handshake (no tokens used) ──
// → [{ name, description }] of the commands it lists (skills and slash commands), with the skills' links added the
// way a turn adds them (and removed after); null when it is not installed
export function seenSkills({ cwd } = {}) {
  const b = bin();
  if (!b) return Promise.resolve(null);
  const links = linkSkills(cwd, { native: 'claude', tag: 'probe' });
  return initAnswer(b, { cwd, extraArgs: links ? ['--add-dir', links.root] : [] })
    .then((r) => (Array.isArray(r.commands) ? r.commands : []).map((c) => ({ name: String((c && c.name) || ''), description: String((c && c.description) || '').slice(0, 200) })).filter((c) => c.name))
    .finally(() => {
      // (the process is stopped by now: initAnswer kills it when it answers)
      if (links) setTimeout(() => links.dispose(), 500);
    });
}

// ── models: the CLI's own list, from the SDK initialize handshake (no tokens used) ──
export function listModels({ cwd } = {}) {
  const b = bin();
  if (!b) return Promise.resolve([]);
  return initAnswer(b, { cwd }).then((r) =>
    (Array.isArray(r.models) ? r.models : []).map((m) => ({
      id: String(m.value),
      label: String(m.displayName || m.value),
      description: String(m.description || ''),
      efforts: m.supportsEffort && Array.isArray(m.supportedEffortLevels) && m.supportedEffortLevels.length ? m.supportedEffortLevels.map(String) : null,
      vision: true,
    })),
  );
}

// the answer to the SDK initialize request (models, commands, account…), then the process is stopped
function initAnswer(b, { cwd, extraArgs = [] } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawnBin(b, [...BASE_ARGS, ...extraArgs], { cwd: cwd || process.cwd() });
    let settled = false;
    const finish = (err, answer) => {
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
      else resolve(answer);
    };
    const timer = setTimeout(() => finish(new Error('claude did not answer the initialize request')), 30000);
    let stderr = '';
    child.stderr.on('data', (d) => (stderr = (stderr + d).slice(-2000)));
    child.on('error', (err) => finish(err));
    child.on('exit', (code) => finish(new Error(`claude exited (${code}) ${stderr.trim().slice(0, 200)}`)));
    readJsonLines(child.stdout, (msg) => {
      if (msg.type !== 'control_response' || !msg.response || msg.response.request_id !== 'init') return;
      finish(null, msg.response.response || {});
    });
    child.stdin.write(`${JSON.stringify({ type: 'control_request', request_id: 'init', request: { subtype: 'initialize', hooks: null } })}\n`);
  });
}

// ── approvals: Claude Code's permission prompt → our BOSS ENCOUNTER ──────
// Bash and PowerShell are both commands: ALWAYS covers the command's head (approvals.js), not the tool
const TOOL_AS = { Bash: 'run_command', PowerShell: 'run_command', Monitor: 'run_command', Edit: 'edit_file', MultiEdit: 'edit_file', NotebookEdit: 'edit_file', Write: 'write_file' };
// a tool → the kind of call it is for the BOSS, ALWAYS and the prohibitions. A tool this table does not know that
// carries a command (a new one that runs a shell command, like Monitor) is a command too: otherwise its ALWAYS would
// cover the whole tool, whatever command it runs, and the prohibitions would never see it
export const toolAs = (name, input) => TOOL_AS[name] || (input && typeof input.command === 'string' && input.command.trim() ? 'run_command' : name);
const within = (dir, p) => {
  const rel = path.relative(dir, p);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

// what Claude Code can do for the prohibitions (server/prohibitions.js): its PreToolUse hook shows every tool
// call before it runs, a deny carries words for the model, and the appended prompt is given every turn.
// For the backstage model (server/backstage.js): answers in a JSON schema (--json-schema), every tool off (--tools "").
// Skills (server/skills/): it reads .claude/skills itself, and the others through a folder of links given with
// --add-dir ('claude')
// Instructions sent while a turn runs (steer): a user line written to stdin during the turn (see "instructions during
// a turn" below)
// ask: its own AskUserQuestion becomes a choice card (server/questions.js)
export const CAPS = { preToolHook: true, reasons: true, instructionsEachTurn: true, structured: 'schema', toolsOff: true, skills: 'claude', steer: true, ask: 'tool' };

// the change a file tool makes, for the prohibitions' operation (details.op.change)
function changeOf(name, input) {
  if (name === 'Write') return { type: 'write', content: String(input.content ?? '') };
  if (name === 'Edit') return { type: 'edit', old: String(input.old_string ?? ''), new: String(input.new_string ?? '') };
  if (name === 'MultiEdit' && Array.isArray(input.edits)) return { type: 'multi', edits: input.edits.map((e) => ({ old: String((e && e.old_string) ?? ''), new: String((e && e.new_string) ?? '') })) };
  return null;
}

// scratch: the session's scratch folder; a file there is treated like one in the workspace
// extra: the folders besides the workspace that count as the session's own (its scratch folder; GameMaster's
// --add-dir folders: the user's folders). A file in the app's data folder (outside its exceptions, tools.js
// inDataFolder) is asked every time, except in FULL (details.sensitive), as a command that names it is
async function approvalFor(name, input, workspace, extra = null) {
  const got = await approvalOf(name, input, workspace, extra);
  const file = input.file_path || input.notebook_path || '';
  if (file && got.tool !== 'run_command' && inDataFolder(path.resolve(workspace, file))) {
    got.details = { ...got.details, sensitive: true, risk: 'high', note: `${got.details.note ? `${got.details.note} · ` : ''}the app's own data folder: asked every time, except in FULL` };
  }
  return got;
}
async function approvalOf(name, input, workspace, extra = null) {
  const roots = (Array.isArray(extra) ? extra : [extra]).filter(Boolean);
  const as = toolAs(name, input);
  const file = input.file_path || input.notebook_path || '';
  const abs = file ? path.resolve(workspace, file) : '';
  const inScratch = !!file && roots.some((r) => within(r, abs));
  const rel = inScratch ? abs : file ? path.relative(workspace, abs) : '';
  const outside = !!file && !inScratch && !within(workspace, abs);
  // PowerShell uses its own quoting/escape dialect ('pwsh'); Bash and other tools use POSIX sh
  const opts = { roots, dialect: name === 'PowerShell' ? 'pwsh' : 'posix' };
  // the file tools' operation, also for a file outside the folder and for a notebook
  const op = file && TOOL_AS[name] && TOOL_AS[name] !== 'run_command' ? { kind: 'write', paths: [abs], cwd: workspace, change: changeOf(name, input) } : null;
  try {
    if (as === 'run_command') {
      const d = await describeForApproval('run_command', { command: input.command || '' }, workspace, opts);
      if (input.description) d.why = String(input.description).slice(0, 600);
      return { tool: as, details: d };
    }
    if (outside) return { tool: as, details: { target: file, note: 'outside the session folder', preview: JSON.stringify(input, null, 2).slice(0, 1600), risk: 'high', ...(op ? { op } : {}) } };
    if (name === 'Write') return { tool: as, details: await describeForApproval('write_file', { path: rel, content: input.content || '' }, workspace, opts) };
    if (name === 'Edit') return { tool: as, details: await describeForApproval('edit_file', { path: rel, old_string: input.old_string || '', new_string: input.new_string || '' }, workspace, opts) };
    if (name === 'MultiEdit' && Array.isArray(input.edits)) {
      const first = input.edits[0] || {};
      const d = await describeForApproval('edit_file', { path: rel, old_string: first.old_string || '', new_string: first.new_string || '' }, workspace, opts);
      return { tool: as, details: { ...d, note: `${input.edits.length} edits`, op } };
    }
  } catch {
    /* fall through to the generic card */
  }
  const target = file || input.command || input.url || input.pattern || input.path || '';
  return { tool: as, details: { target: String(target), preview: JSON.stringify(input, null, 2).slice(0, 1600), risk: 'medium', ...(op ? { op } : {}) } };
}

// a tool call seen by the PreToolUse hook → { tool, details } to check against the prohibitions, or null for a
// tool that touches no command and no named file (Glob only lists names, WebFetch, Task, MCP tools)
async function hookOperation(name, input, workspace, extra) {
  if (TOOL_AS[name] || toolAs(name, input) === 'run_command') return approvalFor(name, input, workspace, extra);
  const file = name === 'Read' || name === 'NotebookRead' ? input.file_path || input.notebook_path : name === 'Grep' ? input.path : '';
  if (!file) return null;
  const abs = path.resolve(workspace, String(file));
  return { tool: name === 'Grep' ? 'grep' : 'read_file', details: { target: String(file), preview: JSON.stringify(input, null, 2).slice(0, 1600), risk: 'low', op: { kind: 'read', paths: [abs], cwd: workspace } } };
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
// the pictures in a tool_result (Read of an image file, an MCP tool's picture): kept for the LOG (tool-images.js)
const resultPictures = (c) => (Array.isArray(c) ? c.filter((b) => b && b.type === 'image' && b.source && b.source.type === 'base64').map((b) => ({ mime: b.source.media_type, data: b.source.data })) : []);
const headline = (s) => {
  const line = String(s || '').split('\n').find((l) => l.trim()) || '';
  return line.length > 70 ? `${line.slice(0, 69)}…` : line;
};

// ── after a result: Claude Code may go on ────────────────────────────────
// A result ends a model turn, not always the process:
//   - background work the model started (Bash run_in_background, Monitor, a background agent) reports back later.
//     Claude Code then starts a turn of its own and may use tools, asking us first (PreToolUse hook, can_use_tool)
//   - a resumed session first reports a task its previous process left behind: a result without a model turn
//     (num_turns 0, empty result) comes before the answer to our prompt
// Those questions come and are answered through stdin. With stdin closed nobody answers: Claude Code cancels the tool
// itself and tells the model "The user doesn't want to take this action right now. STOP…", and the model stops and
// waits for the user. So stdin stays open until Claude Code is done, decided the way the Agent SDK decides it: with
// CLAUDE_CODE_SDK_READS_SESSION_STATE=1 Claude Code reports its state (session_state_changed), and stdin is closed
// when a result came, the state is idle (or the CLI reports none) and no background task runs
// (background_tasks_changed, task_started / task_updated / task_notification).
const STATE_ENV = { CLAUDE_CODE_SDK_READS_SESSION_STATE: '1' };

// The words added to Claude Code's system prompt past this many characters go in a file (--append-system-prompt-file,
// claude.exe 2.x) instead of on the command line: Windows refuses a command line past 32 767 characters (8 191 through
// cmd.exe), and GameMaster's rules with every folder's prohibitions grow past that (spawn ENAMETOOLONG: none of its
// turns started)
export const PROMPT_ARG_MAX = 4000;
function writePromptFile(text) {
  const dir = path.join(DATA_DIR, 'run');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `prompt-${crypto.randomBytes(6).toString('hex')}.md`);
  fs.writeFileSync(file, text, { mode: 0o600 });
  return { file, dispose: () => fs.rmSync(file, { force: true }) };
}
// The limit for background work after the last turn (CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: Claude Code's own, 10
// minutes when not given; 0 = none): past it the background work is stopped and the turn ends. Crunch Code gives
// Claude Code its own setting (OPTIONS → MODELS, settings.bgLimitMin: none by default), so a long job (training a
// model, a long test run) is never stopped by itself: the tab says it works in the background (bg.work), the user
// stops it with STOP. The variable in the server's own environment still wins (the tests shorten it).
let configuredLimitMs = () => 0;
export function setBgLimit(fn) {
  configuredLimitMs = typeof fn === 'function' ? fn : () => 0;
}
export function bgCeilingMs(env = process.env) {
  const raw = env.CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS;
  const v = raw == null || raw === '' ? NaN : Number(raw);
  if (Number.isFinite(v) && v >= 0) return v;
  let ms = 0;
  try {
    ms = Number(configuredLimitMs()) || 0;
  } catch {
    ms = 0;
  }
  return ms > 0 ? ms : 0;
}
// a result, nothing in the background, the state not idle: stdin is closed after this long without any news
// (Claude Code reports idle at the end of each turn; a turn it starts by itself shows within seconds)
const NO_IDLE_MS = 60000;
// the background list emptied after the result: the turn the finished task starts is awaited this long (it starts at
// once; with a CLI that reports no state it shows only when the model answers)
const SETTLE_MS = 3000;
const SETTLE_NO_STATE_MS = 15000;
const TASK_DONE = new Set(['completed', 'failed', 'killed', 'stopped']);
// Claude Code's words in a tool result when it cancelled the tool itself (nobody could answer its question)
export const CLI_CANCEL = "The user doesn't want to take this action right now";

// ── instructions during a turn (steer) ───────────────────────────────────
// What Claude Code 2.1.318 does with a user line that comes on stdin while a turn runs (read from claude.exe's own
// JS, no model call):
//   - the -p loop reads stdin the whole time; a user line goes into its command queue, also while a turn runs (it
//     marks it "behindRunningTurn")
//   - at its next step the running turn takes the queued prompts as queued_command attachments
//     (getQueuedCommandAttachments; counted as "input_host_mid_turn_prompt"), worded for the model as
//     "The user sent a new message while you were working:\n<text>\n\nThis is how Claude Code surfaces messages the
//     user sends mid-turn — within the running turn, often alongside the next tool result, rather than as a separate
//     conversation turn. Address the message above as you continue this turn."
//   - so the model reads it after the next tool result, in the same turn. When the model ends its turn without
//     another tool call, the line stays queued and Claude Code answers it as a new turn right after the result: one
//     more result (the Agent SDK's streaming input describes the same queue: messages are processed in order)
// Here: an instruction is written as soon as it comes (inbox.onPush), while stdin is open, and the page is told it
// was read (steer.read). A result after such a write may come before Claude Code took it: stdin then stays open a
// little longer (SETTLE_MS with state reports, SETTLE_NO_STATE_MS without), and the turn it starts is shown as a new
// step. Written after the last result (Claude Code was done), it starts a new turn at once: stdin stays open until
// that turn's result. The answers of all the turns are joined (texts).
export function writeClaudeSteers({ inbox, ready, write, closeInput, emit }) {
  const batch = inbox.take({ pending: true });
  const got = [];
  for (const [i, it] of batch.entries()) {
    if (!ready()) {
      returnSteers(inbox, batch.slice(i));
      break;
    }
    if (!beginSteer(it)) continue;
    const written = isNotice(it) ? (err) => {
      if (settleSteer(it, !err) && !err) emit({ type: 'steer.read', ids: [it.id] });
    } : undefined;
    try {
      write(it, written);
      got.push(it);
    } catch {
      closeInput();
      returnSteers(inbox, batch.slice(i));
      break;
    }
  }
  const ids = got.filter((it) => !isNotice(it)).map((it) => it.id);
  if (ids.length) emit({ type: 'steer.read', ids });
  return got;
}

// the processes still running, by Claude Code session id: a turn that resumes a session whose process runs stops it
const live = new Map();

// end_session (Claude Code stops its background work and exits), stdin closed, killed after 3 s; resolves when it
// has exited (or after 6 s)
function stopProcess(child, exited) {
  try {
    if (child.stdin.writable) {
      child.stdin.write(`${JSON.stringify({ type: 'control_request', request_id: `end-${Date.now()}`, request: { subtype: 'end_session' } })}\n`);
      child.stdin.end();
    }
  } catch {
    /* gone */
  }
  // (still running after 3 s: it and what runs under it, so no command of the old process goes on)
  const kill = setTimeout(() => killTree(child), 3000);
  return Promise.race([exited, new Promise((r) => setTimeout(r, 6000))]).finally(() => clearTimeout(kill));
}

// runTurn({ messages, emit, signal, approve, workspace, model, effort, appendSystemPrompt,
//           resume, onSession, permission, jsonSchema, disallowedTools, maxTurns }) — resolves
//           when the turn is over (the process has exited)
// scratch: the session's scratch folder — given with --add-dir, so Claude Code reads there without asking
// (writes still ask, like in the workspace)
// inbox: the instructions sent while the turn runs (sessions.js), or null (see "instructions during a turn")
export function runTurn(opts) {
  const b = bin();
  if (!b) throw new Error('Claude Code (claude) is not installed');
  // Ephemeral tool-free forks (/btw) run alongside an active session without stopping its process.
  const ephemeralFork = !!(opts.forkSession && opts.noTools);
  const prev = !ephemeralFork && opts.resume ? live.get(opts.resume) : null;
  if (!prev) return startTurn(b, opts, false);
  // the session's earlier process still runs (its questions would reach nobody, and both would write the same
  // session): it is stopped first, and the LOG says so
  return stopProcess(prev.child, prev.exited).then(() => startTurn(b, opts, true));
}

// When a READ ONLY turn opts out of plan mode (e.g. kind: 'review' audit sessions),
// run Claude Code in default permission mode with write and plan-mode tools disallowed so
// ExitPlanMode never collides with the review prompt while can_use_tool still enforces READ ONLY.
export const READ_NO_PLAN_DISALLOWED = ['Edit', 'Write', 'NotebookEdit', 'EnterPlanMode', 'ExitPlanMode'];

export function resolvePermissionConfig({ permission = 'ask', noPlan = false, disallowedTools = null, approve = null } = {}) {
  const skipPlan = Boolean(noPlan || (approve && approve.noPlan));
  const useReadNoPlan = permission === 'read' && skipPlan;
  const permissionMode = permission === 'read' && !useReadNoPlan ? 'plan' : 'default';
  const base = Array.isArray(disallowedTools) ? disallowedTools.filter(Boolean) : [];
  const merged = useReadNoPlan ? [...new Set([...base, ...READ_NO_PLAN_DISALLOWED])] : [...new Set(base)];
  return { permissionMode, disallowedTools: merged };
}

// env: variables added to the process's environment (a Swarm agent's ports and name: its Bash commands inherit them)
// ask: the session's choice cards (sessions.js ask, server/questions.js): AskUserQuestion waits for the user's answer
// there and goes back as the allow answer's updatedInput. Without it (a RAID worker, a Swarm agent, the desk), the
// question is refused with words, so the model decides by itself
// addDirs: more folders the session works in (GameMaster: the user's folders): --add-dir, so Claude Code reads there
// without asking; a write there is still asked (default mode) and answered by the permission mode, as in the workspace
function startTurn(b, { messages, emit, signal, approve, workspace, model, effort, appendSystemPrompt, resume, resumeSessionAt = null, forkSession = false, onSession, onCheckpoint = null, permission = 'ask', noPlan = false, jsonSchema = null, disallowedTools = null, maxTurns = null, equipKit = null, scratch = null, noTools = false, skills = true, inbox = null, notice = '', carryHistory = null, env = null, ask = null, addDirs = null }, stoppedPrev) {
  const mouse = noTools ? null : equipKit?.mouseHistory?.(emit);
  emit = searchEvents(equipKit, mouse?.emit || emit);
  const last = messages[messages.length - 1];
  // the CLI always asks (default mode) and our approvals answer by the session's permission mode;
  // READ ONLY uses plan mode unless noPlan is set (e.g. review sessions disallow write/plan tools instead)
  const permCfg = resolvePermissionConfig({ permission, noPlan, disallowedTools, approve });
  const args = [...BASE_ARGS, '--include-partial-messages', '--permission-mode', permCfg.permissionMode];
  if (scratch) args.push('--add-dir', scratch);
  const added = Array.isArray(addDirs) ? addDirs.filter(Boolean) : [];
  for (const d of added) args.push('--add-dir', d);
  // the folders a write may land in as the session's own (not "outside the session folder")
  const extra = [scratch, ...added].filter(Boolean);
  // the skills (server/skills/): Claude Code loads <dir>/.claude/skills of an added folder, so this turn gets a
  // folder of links to the ones it does not read by itself (the repository's .crunch-code/skills, DATA_DIR/skills,
  // .agents/skills; one per name). The links go when the process ends (server/skills/links.js)
  const links = !noTools && skills !== false ? linkSkills(workspace, { native: 'claude', tag: scratch ? path.basename(scratch) : '' }) : null;
  if (links) args.push('--add-dir', links.root);
  if (model && model !== 'default') args.push('--model', model);
  if (effort && effort !== 'off') args.push('--effort', effort);
  if (resume) {
    args.push('--resume', resume);
    if (resumeSessionAt) args.push('--resume-session-at', resumeSessionAt);
    if (forkSession) args.push('--fork-session');
  }
  // the words added to its system prompt: on the command line when short; longer ones (GameMaster's rules with every
  // folder's prohibitions, tens of thousands of characters) in a file only this turn uses, in DATA_DIR/run as the MCP
  // config (mode 600; removed when the process ends), given with --append-system-prompt-file. Windows starts no
  // program whose command line passes 32 767 characters (spawn ENAMETOOLONG; 8 191 through cmd.exe)
  const promptFile = appendSystemPrompt && appendSystemPrompt.length > PROMPT_ARG_MAX ? writePromptFile(appendSystemPrompt) : null;
  if (promptFile) args.push('--append-system-prompt-file', promptFile.file);
  else if (appendSystemPrompt) args.push('--append-system-prompt', appendSystemPrompt);
  if (jsonSchema) args.push('--json-schema', JSON.stringify(jsonSchema));
  // the backstage model (server/backstage.js): no built-in tool, no MCP server, nothing kept to resume
  if (noTools) args.push('--tools', '', '--strict-mcp-config', '--no-session-persistence');
  else if (permCfg.disallowedTools.length) args.push('--disallowedTools', permCfg.disallowedTools.join(','));
  if (maxTurns) args.push('--max-turns', String(maxTurns));
  // the session's equipment: Claude Code runs the MCP servers itself and asks before each use (can_use_tool);
  // its tools "mcp__<equipment>__<tool>" are shown and approved as the equipment's own
  const mcp = equipKit && !noTools ? equipKit.harnessConfig() : null;
  if (mcp) args.push('--mcp-config', mcp.file);
  const hasSearch = mcp && searchKitActive(equipKit);
  const privateSearch = (name) => hasSearch && searchMcpName(name);
  const wrongSearch = 'This tool does not belong to the current Crunch Search session.';
  const asEquip = (name) => {
    const m = /^mcp__(.+?)__(.+)$/.exec(String(name || ''));
    if (!m || !mcp) return null;
    const srv = m[1];
    if (!mcp.ids.includes(srv) && !(srv === 'crunch_sh' && mcp.ids.includes('crunch-sh')) && !(srv === 'crunch_mouse' && mcp.ids.includes('crunch-mouse'))) return null;
    const eq = equipKit.resolve(`${srv}/${m[2]}`);
    if (eq?.searchPrivate && (!hasSearch || !/^crunch-search-[a-f0-9]{24}$/.test(srv))) return null;
    return eq;
  };
  // the prohibitions alone (approvals.js checkProhibited), when the session gives it: the hook is registered then
  const hookCheck = approve && typeof approve.check === 'function' ? approve.check : null;
  // the outcome guard (server/outcome.js), when the session gives it: a command's files before it runs (the PreToolUse
  // hook, again right before it runs when the user answered a question) and after (the PostToolUse hook; without it,
  // its tool_result). Its words for the model go with the result (additionalContext), or to the next turn
  const outcome = hookCheck && approve.outcome ? approve.outcome : null;

  const turn = new Promise((resolve, reject) => {
    // (Claude Code gets the same limit for its background work as Crunch Code waits for: 0 = none). CRUNCH_SCRATCH: the
    // session's scratch folder, for the commands it runs (scripts/lib/cdp.mjs keeps a test browser's profile there)
    const child = spawnBin(b, args, { cwd: workspace, env: { ...safeEnv(b.keep), ...(env || {}), ...(scratch ? { CRUNCH_SCRATCH: scratch } : {}), ...STATE_ENV, CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: String(bgCeilingMs()) } });
    const exited = new Promise((r) => child.once('exit', r));
    child.stdin.on('error', () => {}); // a process gone before a write: its exit says what happened
    if (mcp) {
      child.once('exit', () => mcp.dispose());
      child.once('error', () => mcp.dispose());
    }
    if (promptFile) {
      child.once('exit', () => promptFile.dispose());
      child.once('error', () => promptFile.dispose());
    }
    if (links) {
      child.once('exit', () => links.dispose());
      child.once('error', () => links.dispose());
    }
    // this process under its Claude Code session id (from --resume, then from init)
    // Ephemeral tool-free forks (/btw) never claim or overwrite the main session's entry in live.
    const ephemeralFork = !!(forkSession && noTools);
    let liveId = null;
    const disown = () => {
      if (liveId && live.get(liveId) && live.get(liveId).child === child) live.delete(liveId);
    };
    const own = (id) => {
      if (ephemeralFork || !id || id === liveId) return;
      disown();
      liveId = id;
      live.set(id, { child, exited });
    };
    own(resume);
    const send = (obj, written) => {
      if (child.stdin.writable) child.stdin.write(`${JSON.stringify(obj)}\n`, written);
    };
    let step = 0;
    let prefillOpen = false;
    let thinkingOpen = false;
    let sawText = false;
    let resultSeen = false;
    let failed = null;
    let stderr = '';
    let lastMsgUuid = null;
    const texts = []; // each model turn's result text (a turn Claude Code started by itself adds one)
    let structured = null; // --json-schema: the last structured_output, as JSON text
    const toolCalls = new Set();
    const toolNames = new Map(); // tool_use id → the name shown
    const denied = new Set(); // tool_use ids we answered "deny" (hook or permission)
    const limitsSaid = new Set(); // a limit notice is said once per turn (per level and window)
    // Claude Code's compaction (status 'compacting' … compact_boundary): one CRUNCH line. crunchId: the one at work
    let crunchN = 0;
    let crunchId = null;
    let crunchChars = -1;
    let crunchOk = false; // its status said success, and no compact_boundary came yet
    const crunchStart = (chars) => {
      if (!crunchId) {
        crunchId = `cc${++crunchN}`;
        crunchChars = -1;
        crunchOk = false;
        emit(crunchEvent({ id: crunchId, phase: 'start', by: 'Claude Code' }));
      }
      if (Number(chars) > 0 && chars !== crunchChars) {
        crunchChars = chars;
        emit(crunchEvent({ id: crunchId, phase: 'progress', chars }));
      }
    };
    const asking = new Map(); // can_use_tool request id → AbortController (closes the encounter if withdrawn)
    // AskUserQuestion → the answer to can_use_tool (without its toolUseID)
    const answerAsk = async (input, id, sig) => {
      if (!ask) return { behavior: 'deny', message: NO_ASK };
      const q = cleanQuestions(input, 'claude');
      if (!q) return { behavior: 'deny', message: 'Crunch Code could not show these questions: none has a question text. Ask in your reply instead.' };
      const answer = await ask({ id, source: 'claude', title: q.title, questions: q.questions, signal: sig });
      const updatedInput = claudeInput(input, q.questions, answer);
      return updatedInput ? { behavior: 'allow', updatedInput } : { behavior: 'deny', message: 'The questions were cancelled: the turn was stopped.' };
    };
    const blocks = new Map(); // stream content-block index → kind
    // after a result (see above)
    let state = null; // session_state_changed: 'running' | 'idle' | 'requires_action'; null: the CLI reports none
    let afterResult = false; // a result came, and no model output or tool question since
    let lastModelLess = false; // that result had no model turn
    let modelSpoke = false; // the model has answered in this process
    let inputClosed = false;
    const bg = new Map(); // running background tasks: task id → description
    const taskNames = new Map(); // task id → description (task_started)
    let waitSaid = false; // the LOG has said that Claude Code waits for background work (once per wait)
    let lastNotice = ''; // the last task notification since the result (what Claude Code goes on with)
    let settleTimer = null;
    let ceilingTimer = null;
    let bgSaid = ''; // the background work last told to the page (bg.work)
    // instructions during a turn (see above); not for a structured answer, the backstage model, or /compact
    const compactAsk = !jsonSchema && !noTools ? compactCommand(last && last.content) : null;
    const reviewAsk = !jsonSchema && !noTools && !compactAsk ? reviewCommand(last && last.content) : null;
    const steerInbox = inbox && !jsonSchema && !noTools && !compactAsk ? inbox : null;
    if (!steerInbox) inbox?.closeNotices?.();
    let promptSent = false;
    let confirmNotice;
    let steerQueued = false; // one was written while a model turn ran: Claude Code may answer it after the result
    let steerTurnWait = false; // one was written after a result: the turn that answers it is still to come

    const closeInput = () => {
      if (inputClosed) return;
      inputClosed = true;
      steerInbox?.closeNotices?.();
      clearTimeout(settleTimer);
      clearTimeout(ceilingTimer);
      try {
        child.stdin.end();
      } catch {
        /* gone */
      }
    };
    const bgList = () => [...bg.values()].map((d) => headline(d) || '?').join(', ').slice(0, 300);
    // nothing new for too long after a result: with background work running it is stopped (Claude Code's own limit);
    // without, stdin is closed (no idle report came)
    let ceilingForBg = false;
    const armCeiling = () => {
      if (inputClosed || (ceilingTimer && ceilingForBg === bg.size > 0)) return;
      clearTimeout(ceilingTimer);
      ceilingTimer = null;
      ceilingForBg = bg.size > 0;
      const ms = ceilingForBg ? bgCeilingMs() : NO_IDLE_MS;
      if (!ms) return;
      ceilingTimer = setTimeout(() => {
        ceilingTimer = null;
        if (inputClosed || !afterResult) return;
        if (!bg.size) return closeInput();
        const min = Math.round(ms / 60000);
        emit({ type: 'notice', level: 'warn', key: 'srv.notice.bgCeiling', vars: { list: bgList(), min }, message: `Claude Code's background work (${bgList()}) was still running ${min} min after its last turn: it was stopped` });
        inputClosed = true;
        clearTimeout(settleTimer);
        stopProcess(child, exited);
      }, ms);
    };
    // Claude Code goes on after a result (model output, a tool question): the LOG says why, in a step of its own
    const resumed = () => {
      clearTimeout(ceilingTimer);
      ceilingTimer = null;
      clearTimeout(settleTimer);
      if (!afterResult) return;
      afterResult = false;
      // the model works again: not "in the background" any more
      if (bgSaid) {
        bgSaid = '';
        emit({ type: 'bg.work', n: 0, list: '' });
      }
      if (steerTurnWait) {
        // the turn that answers an instruction written after the result (its step is already shown)
      } else if (waitSaid || lastNotice) {
        emit({ type: 'notice', level: 'info', key: 'srv.notice.bgContinue', vars: { what: lastNotice }, message: `Claude Code goes on after a background task's notice${lastNotice ? `: ${lastNotice}` : ''}` });
        emit({ type: 'step.end', step });
        startStep('RESULTS', estimateTokens(lastNotice));
      } else if (steerQueued) {
        // the instruction written during the turn was still queued: Claude Code answers it in a turn of its own
        emit({ type: 'step.end', step });
        startStep('PROMPT', 1);
      }
      steerTurnWait = false;
      steerQueued = false;
      waitSaid = false;
      lastNotice = '';
    };
    // fresh: called for a result or an idle report; otherwise the background list changed after the result, and the
    // turn a finished task starts may still come
    // what runs in the background after the answer, for the tab and the STOP button (sessions.js: run.phase 'bg');
    // said when it changes, and once more (n 0) when it is over (bgSaid: what was said last)
    const sayBg = () => {
      const key = afterResult && bg.size ? `${bg.size}|${bgList()}` : '';
      if (key === bgSaid) return;
      bgSaid = key;
      emit({ type: 'bg.work', n: afterResult ? bg.size : 0, list: afterResult && bg.size ? bgList() : '' });
    };
    const maybeClose = (fresh) => {
      if (inputClosed || !afterResult) return;
      clearTimeout(settleTimer);
      sayBg();
      if (bg.size) {
        if (!waitSaid) {
          waitSaid = true;
          emit({ type: 'notice', level: 'info', key: 'srv.notice.bgWait', vars: { list: bgList(), n: bg.size }, message: `Claude Code's background work is still running (${bgList()}). The turn stays open: Claude Code goes on when it reports back. STOP ends it, with the background work.` });
        }
        return armCeiling();
      }
      if (asking.size) return;
      // an instruction written after the result: stdin stays open for the turn that answers it (the ceiling still
      // closes it when nothing comes)
      if (steerTurnWait) return armCeiling();
      if (state && state !== 'idle') return armCeiling();
      let wait = 0;
      if (!fresh) wait = state ? SETTLE_MS : SETTLE_NO_STATE_MS;
      else if (!state && lastModelLess && !modelSpoke) wait = SETTLE_NO_STATE_MS; // our prompt's turn is still to come
      // an instruction written during the turn may still be queued: Claude Code answers it right after this result
      if (steerQueued) wait = Math.max(wait, state ? SETTLE_MS : SETTLE_NO_STATE_MS);
      if (!wait) return closeInput();
      settleTimer = setTimeout(() => {
        if (afterResult && !bg.size && !asking.size && (!state || state === 'idle')) closeInput();
      }, wait);
    };
    // the background list from Claude Code's messages; ambient tasks (long-lived watchers) are not waited for
    const noteTask = (id, desc) => {
      if (!id) return;
      bg.set(String(id), String(desc || taskNames.get(String(id)) || ''));
    };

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

    // the instructions waiting in the inbox → user lines on stdin (see "instructions during a turn"); with stdin
    // closed they stay in the inbox (sessions.js makes them the next turn)
    const writeSteer = () => {
      if (!steerInbox || !promptSent || inputClosed || !child.stdin.writable || !steerInbox.size) return;
      const got = writeClaudeSteers({
        inbox: steerInbox, emit, closeInput,
        ready: () => !inputClosed && child.stdin.writable,
        write: (it, written) => send({ type: 'user', message: { role: 'user', content: toClaudeContent(it.content) }, parent_tool_use_id: null, session_id: liveId || resume || '' }, written),
      });
      if (!got.length) return;
      if (!afterResult) {
        steerQueued = true;
        return;
      }
      // Claude Code was done (a result came): the instruction starts a new turn, and stdin stays open until that
      // turn goes on (resumed), then until its result. After a result without a model turn our prompt's turn is still
      // to come, and may take it instead (steerQueued: a short wait after that turn's result)
      if (!steerTurnWait) {
        steerTurnWait = true;
        steerQueued = steerQueued || lastModelLess;
        emit({ type: 'step.end', step });
        startStep('PROMPT', got.reduce((s, it) => s + estimateTokens(String(it.text || contentText(it.content))), 0));
      }
      clearTimeout(settleTimer);
      clearTimeout(ceilingTimer);
      ceilingTimer = null;
      armCeiling();
    };
    const offPush = steerInbox ? steerInbox.onPush(writeSteer) : () => {};

    // STOP: the processes under Claude Code are listed, Claude Code gets its interrupt (and end_session with
    // background work running: it ends that work itself), and 2.5 s later, or when it has exited, whatever of them
    // still runs is stopped (proc-tree.js: its commands' children would go on after it, on Windows above all)
    let stopping = null;
    const onAbort = () => {
      stopping = stopTurnTree(child, {
        graceMs: 2500,
        polite: () => {
          send({ type: 'control_request', request_id: `interrupt-${Date.now()}`, request: { subtype: 'interrupt' } });
          if (bg.size) send({ type: 'control_request', request_id: `end-${Date.now()}`, request: { subtype: 'end_session' } });
        },
      });
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    const stopTimers = () => {
      clearTimeout(settleTimer);
      clearTimeout(ceilingTimer);
    };
    child.on('error', (err) => {
      stopTimers();
      disown();
      offPush();
      reject(err);
    });
    child.stderr.on('data', (d) => (stderr = (stderr + d).slice(-4000)));
    child.on('exit', (code) => {
      stopTimers();
      disown();
      offPush();
      if (signal) signal.removeEventListener('abort', onAbort);
      endPrefill();
      closeThinking();
      // stopped: the turn ends once what it started is gone too
      if (signal && signal.aborted) return settleStop(stopping).then(() => reject(new Error('aborted')));
      // a compaction whose compact_boundary never came: its line ends anyway
      if (crunchId) emit(crunchEvent({ id: crunchId, ...(crunchOk ? { phase: 'done' } : { phase: 'failed', reason: 'ended' }), by: 'Claude Code' }));
      if (failed) emit({ type: 'error', message: failed });
      else if (!resultSeen) emit({ type: 'error', message: `Claude Code stopped (exit ${code}) ${stderr.trim().split('\n').slice(-3).join(' ')}`.trim() });
      const finish = () => {
        emit({ type: 'step.end', step });
        if (!failed && resultSeen) emit({ type: 'turn.end', messages: [{ role: 'assistant', content: structured != null ? structured : texts.join('\n\n') }] });
        resolve();
      };
      // the outcome guard's last look at the background commands, before the turn ends
      if (outcome) outcome.end().catch(() => {}).then(finish);
      else finish();
    });

    readJsonLines(
      child.stdout,
      async (msg) => {
        // subagent traffic (Task tool) carries a parent id; only the main thread is shown
        if (msg.parent_tool_use_id) return;
        switch (msg.type) {
          case 'system':
            if (msg.subtype === 'init' && msg.session_id) {
              // A missing --resume target can fail after the stdin write, before this session opens.
              confirmNotice?.();
              confirmNotice = null;
              own(msg.session_id);
              if (onSession && !ephemeralFork) onSession(msg.session_id);
            } else if (msg.subtype === 'session_state_changed') {
              state = typeof msg.state === 'string' ? msg.state : null;
              if (state === 'idle') maybeClose(true);
              else {
                clearTimeout(settleTimer); // a turn of its own begins (or a question waits)
                // the turn that answers an instruction written after the result has begun: no ceiling while it runs
                if (steerTurnWait && state === 'running') {
                  clearTimeout(ceilingTimer);
                  ceilingTimer = null;
                }
              }
            } else if (msg.subtype === 'background_tasks_changed' && Array.isArray(msg.tasks)) {
              bg.clear();
              for (const t of msg.tasks) if (t && !t.ambient) noteTask(t.task_id, t.description || t.task_type);
              maybeClose(false);
            } else if (msg.subtype === 'task_started' && msg.task_id) {
              taskNames.set(String(msg.task_id), String(msg.description || msg.task_type || ''));
              if (msg.is_backgrounded === true && !msg.ambient) noteTask(msg.task_id, msg.description);
              maybeClose(false);
            } else if (msg.subtype === 'task_updated' && msg.task_id && msg.patch) {
              if (msg.patch.is_backgrounded === true) noteTask(msg.task_id);
              if (TASK_DONE.has(msg.patch.status)) bg.delete(String(msg.task_id));
              maybeClose(false);
            } else if (msg.subtype === 'task_notification' && msg.task_id) {
              if (!msg.status || TASK_DONE.has(msg.status)) bg.delete(String(msg.task_id));
              if (afterResult) lastNotice = headline(msg.summary || taskNames.get(String(msg.task_id)) || '');
              maybeClose(false);
            } else if (msg.subtype === 'status') {
              // a compaction at work (again every 30 s), then its result: a failure is said here, a success by
              // compact_boundary (it carries the numbers)
              if (msg.status === 'compacting') crunchStart(msg.compact_output_chars);
              else if (msg.compact_result === 'success' && crunchId) crunchOk = true;
              else if (msg.compact_result === 'failed') {
                emit(crunchEvent({ id: crunchId || `cc${++crunchN}`, phase: 'failed', by: 'Claude Code', reason: msg.compact_error || 'failed' }));
                crunchId = null;
              }
            } else if (msg.subtype === 'compact_boundary') {
              const m = msg.compact_metadata || {};
              emit(crunchEvent({ id: crunchId || `cc${++crunchN}`, phase: 'done', by: 'Claude Code', trigger: m.trigger, before: m.pre_tokens, after: m.post_tokens, ms: m.duration_ms }));
              crunchId = null;
            }
            break;
          case 'control_response': {
            // the answer to our initialize: a CLI that did not take the PreToolUse hook (hooks_applied false, or an
            // error) stops only what it asks for; the page says so once
            const r = msg.response || {};
            if (r.request_id === 'init' && hookCheck && (r.subtype === 'error' || (r.response && r.response.hooks_applied === false))) {
              emit({ type: 'notice', level: 'warn', key: 'srv.notice.noHook', message: 'Claude Code did not take the PreToolUse hook: prohibitions stop only what it asks permission for' });
            }
            break;
          }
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
            resumed();
            modelSpoke = true;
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
            } else if (ev.type === 'message_start' && ev.message && ev.message.usage) {
              // the size of each model request (its whole input, cached or not): the record's peak context
              // (.crunch-code/skills/session-run-metrics; the final usage only has the turn's sums)
              const u = ev.message.usage;
              emit({ type: 'usage.step', prompt: (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0) });
            }
            break;
          }
          case 'assistant': {
            if (typeof msg.uuid === 'string' && msg.uuid) lastMsgUuid = msg.uuid;
            else if (msg.message && typeof msg.message.uuid === 'string' && msg.message.uuid) lastMsgUuid = msg.message.uuid;
            const content = (msg.message && msg.message.content) || [];
            resumed();
            modelSpoke = true;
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
                if (privateSearch(c.name)) {
                  const name = eq?.searchPrivate ? eq.full : 'crunch-search/tool';
                  toolNames.set(c.id, name);
                  emit({ type: 'tool.call', id: c.id, name, args: '{}' });
                  continue;
                }
                toolNames.set(c.id, eq ? eq.full : c.name);
                mouse?.note(c.id, eq);
                // a write to one of the app's key files is shown without what it writes (tools.js hideKeyArgs)
                const input = c.input || {};
                const shown = TOOL_AS[c.name] && TOOL_AS[c.name] !== 'run_command' ? hideKeyArgs(input.file_path || input.notebook_path, input, workspace) : input;
                emit({ type: 'tool.call', id: c.id, name: eq ? eq.full : c.name, args: JSON.stringify(shownEquipmentArgs(mouse, eq, shown)), ...(eq ? { equip: eq.equip, card: eq.card } : {}) });
              }
            }
            sawText = false;
            break;
          }
          case 'user': {
            if (typeof msg.uuid === 'string' && msg.uuid) lastMsgUuid = msg.uuid;
            else if (msg.message && typeof msg.message.uuid === 'string' && msg.message.uuid) lastMsgUuid = msg.message.uuid;
            const content = (msg.message && msg.message.content) || [];
            let resultTokens = 0;
            let any = false;
            for (const c of Array.isArray(content) ? content : []) {
              if (c.type !== 'tool_result') continue;
              if (!any) resumed();
              any = true;
              // a command whose PostToolUse never came (a CLI that did not take it): its files are looked at now; what a
              // protected file's warning decided reaches the model at the next turn
              if (outcome && outcome.has(c.tool_use_id)) {
                try {
                  const words = await outcome.after(c.tool_use_id, { signal });
                  if (words) outcome.later(words.trim());
                } catch {
                  /* the result as it is */
                }
              }
              if (hasSearch && toolNames.get(c.tool_use_id)?.startsWith('crunch-search/')) {
                emit({ type: 'tool.result', id: c.tool_use_id, ok: !c.is_error, summary: c.is_error ? 'failed' : 'done', output: '' });
                continue;
              }
              const out = resultText(c.content);
              resultTokens += estimateTokens(out);
              const record = mouse?.result(c.tool_use_id, !c.is_error, Array.isArray(c.content) ? c.content[0]?.text : c.content,
                typeof c.content === 'string' || (c.content?.length === 1 && c.content[0]?.type === 'text'));
              // Claude Code cancelled the tool itself (its question reached nobody), with words that read as the
              // user's refusal: the LOG says it was not the user
              const cliCancelled = !!c.is_error && out.startsWith(CLI_CANCEL) && !denied.has(c.tool_use_id) && !(signal && signal.aborted);
              const logged = record || { type: 'tool.result', id: c.tool_use_id, ok: !c.is_error, summary: c.is_error ? headline(out) || 'error' : headline(out) || 'done', output: out.slice(0, 4000), ...imageFields(keepToolImages(resultPictures(c.content))) };
              emit({ ...logged, ...(cliCancelled ? { cancelledBy: 'claude-code' } : {}) });
              if (cliCancelled) {
                const tool = toolNames.get(c.tool_use_id) || 'tool';
                emit({ type: 'notice', level: 'warn', key: 'srv.notice.cliCancelled', vars: { tool }, message: `Claude Code cancelled ${tool} by itself (Crunch Code could not answer its question). The user did not refuse it.` });
              }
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
              resumed();
              const input = req.input || {};
              const ctl = new AbortController();
              asking.set(msg.request_id, ctl);
              const onTurnAbort = () => ctl.abort();
              if (signal) signal.addEventListener('abort', onTurnAbort, { once: true });
              // the model asks the user with choices: a card, not a BOSS (server/questions.js)
              if (req.tool_name === ASK_TOOL) {
                const response = await answerAsk(input, req.tool_use_id || msg.request_id, ctl.signal);
                if (signal) signal.removeEventListener('abort', onTurnAbort);
                asking.delete(msg.request_id);
                if (ctl.withdrawn) break;
                if (response.behavior === 'deny' && req.tool_use_id) denied.add(req.tool_use_id);
                send({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: { ...response, toolUseID: req.tool_use_id } } });
                break;
              }
              const eq = asEquip(req.tool_name);
              mouse?.note(req.tool_use_id, eq);
              if (privateSearch(req.tool_name) && (!eq?.searchPrivate || denied.has(req.tool_use_id) || !searchOriginMatches(req.tool_name, req))) {
                if (signal) signal.removeEventListener('abort', onTurnAbort);
                asking.delete(msg.request_id);
                if (req.tool_use_id) denied.add(req.tool_use_id);
                send({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: { behavior: 'deny', message: wrongSearch, toolUseID: req.tool_use_id } } });
                break;
              }
              // Self-guarded built-in MCP servers (crunch-sh, crunch-mouse): their HTTP MCP endpoints run approval,
              // prohibitions, and outcome guard once, so pass through here without a second BOSS encounter.
              if (eq && eq.selfGuarded) {
                if (signal) signal.removeEventListener('abort', onTurnAbort);
                asking.delete(msg.request_id);
                send({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: { behavior: 'allow', updatedInput: input, toolUseID: req.tool_use_id } } });
                break;
              }
              const { tool, details } = eq
                ? { tool: `use_equipment:${eq.full}`, details: { target: eq.full, preview: `${eq.full}\n${JSON.stringify(shownEquipmentArgs(mouse, eq, input), null, 2)}`.slice(0, 2000), risk: 'medium', equip: eq.equip } }
                : await approvalFor(req.tool_name, input, workspace, extra);
              if (req.decision_reason && !details.note) details.note = String(req.decision_reason).slice(0, 200);
              let decision = 'deny';
              let reason = null; // a prohibition's words for the model
              try {
                decision = await approve({ id: req.tool_use_id || msg.request_id, tool, emit, signal: ctl.signal, details, onBlocked: (r) => (reason = r) });
              } catch {
                decision = 'deny';
              }
              if (signal) signal.removeEventListener('abort', onTurnAbort);
              asking.delete(msg.request_id);
              if (ctl.withdrawn) break; // the CLI took the question back: no answer is expected
              const toolUseID = req.tool_use_id;
              if (decision === 'deny' && toolUseID) denied.add(toolUseID);
              // the command runs right after this answer: its "before" is taken again now (the user may have taken minutes)
              if (decision !== 'deny' && outcome && toolUseID && tool === 'run_command') {
                try {
                  await outcome.before(toolUseID, { tool, details, background: runsInBackground(req.tool_name, input) });
                } catch {
                  /* no window */
                }
              }
              const response = decision === 'deny' ? { behavior: 'deny', message: reason || 'The user denied this action. Do not retry it; ask the user or choose another approach.', toolUseID } : { behavior: 'allow', updatedInput: input, toolUseID };
              send({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response } });
            } else if (req.subtype === 'hook_callback') {
              // the PreToolUse hook: every tool call, before Claude Code's own permission rules (a Read, a command
              // allowed in settings.json). Nothing matches: no decision (Claude Code goes on, and asks through
              // can_use_tool when it would). A prohibition matches: the warning decides, allow or deny with words
              const input = req.input || {};
              let output = {};
              if (input.hook_event_name === 'PreToolUse') resumed();
              if (req.callback_id === PRE_HOOK && hookCheck && input.hook_event_name === 'PreToolUse') {
                const ctl = new AbortController();
                asking.set(msg.request_id, ctl);
                const onTurnAbort = () => ctl.abort();
                if (signal) signal.addEventListener('abort', onTurnAbort, { once: true });
                let decision = null;
                let reason = null;
                try {
                  const eq = asEquip(input.tool_name);
                  if (privateSearch(input.tool_name) && (!eq?.searchPrivate || !searchOriginMatches(input.tool_name, input))) {
                    decision = 'deny';
                    reason = wrongSearch;
                  }
                  const h = eq || decision === 'deny' ? null : await hookOperation(String(input.tool_name || ''), input.tool_input || {}, workspace, extra);
                  if (h) decision = await hookCheck({ id: `hook-${input.tool_use_id || req.tool_use_id || msg.request_id}`, tool: h.tool, emit, signal: ctl.signal, details: h.details, onBlocked: (r) => (reason = r) });
                  // a command that goes on: its files before it runs (the outcome guard; a command that only reads gets none)
                  const useId = input.tool_use_id || req.tool_use_id;
                  if (h && h.tool === 'run_command' && decision !== 'deny' && outcome && useId) {
                    try {
                      await outcome.before(useId, { tool: h.tool, details: h.details, background: runsInBackground(String(input.tool_name || ''), input.tool_input || {}) });
                    } catch {
                      /* no window */
                    }
                  }
                } catch {
                  decision = 'deny';
                }
                if (signal) signal.removeEventListener('abort', onTurnAbort);
                asking.delete(msg.request_id);
                if (ctl.withdrawn) break;
                if (decision === 'deny' && (input.tool_use_id || req.tool_use_id)) denied.add(input.tool_use_id || req.tool_use_id);
                if (decision === 'allow') output = { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', permissionDecisionReason: 'The user allowed this action once, although it matches a prohibition.' } };
                else if (decision === 'deny') output = { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason || 'Crunch Code stopped this action: it matches a prohibition.' } };
              } else if (req.callback_id === POST_HOOK && outcome && POST_EVENTS.has(input.hook_event_name)) {
                // the outcome guard: the files the command changed, before the model reads its result. A protected file
                // changed waits on the warning here; what was decided goes to the model with the result
                resumed();
                const useId = input.tool_use_id || req.tool_use_id;
                const ctl = new AbortController();
                asking.set(msg.request_id, ctl);
                const onTurnAbort = () => ctl.abort();
                if (signal) signal.addEventListener('abort', onTurnAbort, { once: true });
                let words = '';
                try {
                  if (useId && outcome.has(useId)) words = await outcome.after(useId, { signal: ctl.signal });
                } catch {
                  words = '';
                }
                if (signal) signal.removeEventListener('abort', onTurnAbort);
                asking.delete(msg.request_id);
                if (ctl.withdrawn) {
                  if (words) outcome.later(words.trim());
                  break;
                }
                if (words) output = { hookSpecificOutput: { hookEventName: input.hook_event_name, additionalContext: words.trim() } };
              }
              send({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: output } });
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
            if (typeof msg.uuid === 'string' && msg.uuid) lastMsgUuid = msg.uuid;
            resultSeen = true;
            clearTimeout(ceilingTimer);
            ceilingTimer = null;
            if (msg.session_id) {
              own(msg.session_id);
              if (onSession && !ephemeralFork) onSession(msg.session_id);
            }
            // a result without a model turn (a resumed session reporting a task its previous process left behind):
            // nothing to show, and our prompt's turn still comes
            const modelLess = msg.subtype === 'success' && !msg.is_error && msg.num_turns === 0 && !msg.result && msg.structured_output == null;
            if (!modelLess) {
              endPrefill();
              closeThinking();
              const u = msg.usage || {};
              const cacheRead = u.cache_read_input_tokens || 0;
              emit({ type: 'usage', prompt: (u.input_tokens || 0) + cacheRead + (u.cache_creation_input_tokens || 0), completion: u.output_tokens || 0, cacheHit: cacheRead, reasoning: null });
              failed = msg.is_error || (msg.subtype && msg.subtype !== 'success') ? String(msg.result || (Array.isArray(msg.errors) && msg.errors.join('; ')) || msg.subtype || 'Claude Code reported an error') : null;
              // with --json-schema the validated answer is structured_output; keep it as JSON text
              if (msg.structured_output != null) structured = JSON.stringify(msg.structured_output);
              else if (msg.result) texts.push(String(msg.result));
              if (!failed && onCheckpoint && lastMsgUuid) onCheckpoint({ harness: ID, sessionId: liveId || resume || null, messageUuid: lastMsgUuid });
            }
            lastModelLess = modelLess;
            afterResult = true;
            // stdin stays open while Claude Code may go on (see "after a result"); closed, the process exits
            maybeClose(true);
            break;
          }
          default:
            break;
        }
      },
      () => {},
    );

    emit({ type: 'turn.start' });
    if (stoppedPrev) emit({ type: 'notice', level: 'warn', key: 'srv.notice.prevStopped', message: "This session's earlier Claude Code process was still running: it was stopped before this turn" });
    startStep('PROMPT', estimateTokens(contentText(last && last.content)));
    // the PreToolUse hook (prohibitions): a long wait for the user's answer; a failed answer blocks the tool
    send({ type: 'control_request', request_id: 'init', request: { subtype: 'initialize', hooks: hookCheck ? (outcome ? HOOKS_WITH_POST : HOOKS) : null } });
    // notice: words before the prompt (sessions.js harnessNotice: the last RAID's result, which this conversation
    // never saw), as a <system-reminder> block, as Codex and the ACP agents get it.
    // Built-in slash commands (/compact, /review → /code-review) must stay at the very start of the prompt,
    // so notice and carryHistory are not prepended to them.
    const first = toClaudeContent(last && last.content);
    let content;
    if (compactAsk) {
      content = first;
    } else if (reviewAsk) {
      content = reviewAsk.target ? `/code-review ${reviewAsk.target}` : '/code-review';
    } else {
      const earlier = carryHistory?.(!!resume);
      const reminder = notice?.text ?? notice;
      confirmNotice = notice?.sent;
      const before = [
        ...(reminder ? [{ type: 'text', text: `<system-reminder>\n${reminder}\n</system-reminder>` }] : []),
        ...(earlier ? [{ type: 'text', text: earlier }] : []),
      ];
      content = before.length ? [...before, ...(Array.isArray(first) ? first : [{ type: 'text', text: String(first || '') }])] : first;
    }
    send({ type: 'user', message: { role: 'user', content }, parent_tool_use_id: null, session_id: resume || '' });
    // instructions that came before the process started go in now (Claude Code queues them behind the prompt)
    promptSent = true;
    writeSteer();
  });
  // the process could not even start: its links, its MCP config and its prompt file go now
  turn.catch(() => {
    if (links) links.dispose();
    if (mcp) mcp.dispose();
    if (promptFile) promptFile.dispose();
  });
  return turn;
}
