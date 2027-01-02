import { shownEquipmentArgs } from '../computer-use-redact.js';
// Codex as an external harness, through `codex app-server`: JSON-RPC over stdio, one JSON object
// per line, no "jsonrpc" field.
//   → {method:'initialize', id, params:{clientInfo}}   ← {id, result}   → {method:'initialized'}
//   → thread/start {cwd, model, approvalPolicy:'on-request', sandbox:'read-only', …}  (or thread/resume)
//   → turn/start {threadId, input:[…]}
//   → turn/steer {threadId, expectedTurnId, input:[…]}  ← {turnId}   (an instruction sent while the turn runs)
//   ← item/started · item/agentMessage/delta · item/reasoning/*Delta · item/completed · turn/completed
//   ← item/commandExecution/requestApproval · item/fileChange/requestApproval   (server → client)
//   → {id, result:{decision:'accept'|'acceptForSession'|'decline'}}
// The sandbox is read-only and the approval policy "on-request": every file edit and every
// command that writes or uses the network asks first, and each ask becomes a BOSS ENCOUNTER.
// Each turn is one app-server process; the conversation continues with thread/resume.
// Send strict outputSchema for closed schemas. Open dictionaries use structured.js text validation.
// Codex compacts its conversation by itself: item/started and item/completed of an item {type:'contextCompaction', id}
// (no numbers in it), and the older notification thread/compacted {threadId, turnId} (Codex 0.172's schema, from
// `codex app-server generate-json-schema`, no model call). The size before is the last thread/tokenUsage/updated
// (tokenUsage.last.totalTokens, of modelContextWindow). One CRUNCH line in the LOG (server/crunch.js crunchEvent).

import fs from 'node:fs';
import { searchEvents, searchKitActive } from '../search/events.js';
import { searchInstructions } from '../search/kit.js';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { resolveBin, spawnBin, runBin, readJsonLines, openTerminal, canWriteStdin } from './bin.js';
import { resultText } from '../equipments/mcp.js';
import { keepToolImages, pictureFromFile, imageFields } from '../tool-images.js';
import { estimateTokens, contentText } from '../tokens.js';
import { describeForApproval, safeEnv, keyShapeOf } from '../tools.js';
import { stopTurnTree, settleStop } from './proc-tree.js';
import { turnGuard } from './turn-guard.js';
import { sendOneByOne } from '../gm/notice-steer.js';
import { noteWrite } from '../written.js';
import { linkSkills } from '../skills/links.js';
import { cleanQuestions, codexAnswers } from '../questions.js';
import { crunchEvent } from '../crunch.js';
import { compactCommand, reviewCommand } from '../skills/command.js';
import { git } from '../orchestrator/worktree.js';

export const ID = 'codex';
export const LABEL = 'Codex';
const BIN_ENV = 'CODEX_BIN'; // CRUNCH_CODEX_BIN
export const INSTALL_HINT = 'npm i -g @openai/codex';
const bin = () => resolveBin('codex', BIN_ENV);
const CLIENT_INFO = { name: 'crunch_code', title: 'Crunch Code', version: '0.1.0' };
const POLICY = { approvalPolicy: 'on-request', approvalsReviewer: 'user' };

// ── a small JSON-RPC peer over a child process ───────────────────────────
export class AppServer {
  // extraArgs: -c overrides (the session's equipment); env: variables to add (the equipment's values)
  // experimental: initialize with capabilities.experimentalApi (Codex sends its EXPERIMENTAL requests, such as
  // item/tool/requestUserInput, only then)
  constructor(b, { cwd, extraArgs = [], env = null, experimental = false } = {}) {
    this.experimental = experimental;
    this.stopping = null; // a STOP's tree stop (runTurn onAbort)
    this.closed = false;
    this.child = spawnBin(b, ['app-server', ...extraArgs], { cwd: cwd || process.cwd(), ...(env ? { env: { ...safeEnv(b.keep), ...env } } : {}) });
    this.nextId = 1;
    this.pending = new Map();
    this.onNotify = () => {};
    this.onRequest = (msg) => this.respondError(msg.id, -32000, `unsupported request: ${msg.method}`);
    this.onStdinBroken = () => {};
    this.stderr = '';
    this.exited = new Promise((resolve) => this.child.on('exit', (code) => resolve(code)));
    let stdinBroken = false;
    const handleStdinBroken = (why) => {
      if (this.closed || stdinBroken) return;
      stdinBroken = true;
      const err = new Error(why);
      this.rejectPending(err);
      this.onStdinBroken(err);
    };
    this.child.stdin?.on('error', (err) => handleStdinBroken(`codex stdin error: ${err?.message || err}`));
    this.child.stdin?.on('close', () => handleStdinBroken('codex stdin closed'));
    this.child.stdout?.on('error', (err) => handleStdinBroken(`codex stdout error: ${err?.message || err}`));
    this.child.stderr?.on('error', () => {});
    this.child.on('error', (err) => this.rejectPending(err));
    this.child.stderr.on('data', (d) => (this.stderr = (this.stderr + d).slice(-4000)));
    this.exited.then((code) => {
      this.rejectPending(new Error(`codex app-server exited (${code}) ${this.stderr.trim().split('\n').slice(-2).join(' ')}`.trim()));
    });
    readJsonLines(this.child.stdout, (msg) => {
      if (msg.method && msg.id != null) this.onRequest(msg);
      else if (msg.method) this.onNotify(msg);
      else if (msg.id != null && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) p.reject(Object.assign(new Error(msg.error.message || 'codex error'), { code: msg.error.code }));
        else p.resolve(msg.result || {});
      }
    });
  }

  rejectPending(err) {
    const entries = [...this.pending.values()];
    this.pending.clear();
    for (const p of entries) {
      if (p.timer) clearTimeout(p.timer);
      p.reject(err);
    }
  }

  write(obj) {
    if (this.closed || !canWriteStdin(this.child.stdin)) return false;
    try {
      this.child.stdin.write(`${JSON.stringify(obj)}\n`);
      return true;
    } catch {
      return false;
    }
  }

  request(method, params, timeout = 60000) {
    if (this.closed || !canWriteStdin(this.child.stdin)) {
      return Promise.reject(new Error('codex app-server stdin is closed'));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = timeout > 0 ? setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`codex: ${method} timed out`));
      }, timeout) : null;
      this.pending.set(id, {
        timer,
        resolve: (r) => (clearTimeout(timer), resolve(r)),
        reject: (e) => (clearTimeout(timer), reject(e)),
      });
      if (!this.write({ method, id, params: params || {} })) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new Error('codex app-server stdin is closed'));
      }
    });
  }

  notify(method, params) {
    this.write(params ? { method, params } : { method });
  }

  respond(id, result) {
    this.write({ id, result });
  }

  respondError(id, code, message) {
    this.write({ id, error: { code, message } });
  }

  async handshake() {
    await this.request('initialize', { clientInfo: CLIENT_INFO, ...(this.experimental ? { capabilities: { experimentalApi: true } } : {}) }, 30000);
    this.notify('initialized');
  }

  close() {
    this.closed = true;
    this.rejectPending(new Error('codex app-server closed'));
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

async function withServer(fn, opts) {
  const b = bin();
  if (!b) throw new Error('Codex (codex) is not installed');
  const s = new AppServer(b, opts);
  try {
    await s.handshake();
    return await fn(s);
  } finally {
    s.close();
  }
}

// ── status / login ──────────────────────────────────────────────────────
// account details are kept to the sign-in type and plan (no e-mail)
export async function status() {
  const b = bin();
  if (!b) return { installed: false };
  const v = await runBin(b, ['--version'], { timeout: 20000 });
  const version = (v.stdout.match(/\d+\.\d+\.\d+/) || [''])[0];
  try {
    const r = await withServer((s) => s.request('account/read', { refreshToken: false }, 30000));
    const loggedIn = !!r.account || r.requiresOpenaiAuth === false;
    return { installed: true, version, path: b.path, loggedIn, account: r.account ? { method: r.account.type || '', plan: r.account.planType || '' } : null, error: null };
  } catch (err) {
    return { installed: true, version, path: b.path, loggedIn: false, account: null, error: String(err.message || err).slice(0, 300) };
  }
}

export const LOGIN_METHODS = [
  { id: 'chatgpt', args: ['login'] },
  { id: 'device', args: ['login', '--device-auth'] },
];

export function login(method = 'chatgpt') {
  const b = bin();
  if (!b) return false;
  const m = LOGIN_METHODS.find((x) => x.id === method) || LOGIN_METHODS[0];
  return openTerminal(b, m.args, 'Codex login');
}

export async function logout() {
  const b = bin();
  if (!b) return { ok: false };
  const r = await runBin(b, ['logout'], { timeout: 20000 });
  return { ok: r.code === 0, output: (r.stdout || r.stderr).trim().slice(0, 300) };
}

// ── plan usage: account/rateLimits/read (no model turn) ─────────────────
// → { plan, bars: [{ minutes, scope, usedPercent, resetsAt }], lines, blocked }; the account id and the reset
// credits' ids are left out
export function shapeCodexLimits(r = {}) {
  const groups = r.rateLimitsByLimitId && typeof r.rateLimitsByLimitId === 'object' ? Object.values(r.rateLimitsByLimitId) : r.rateLimits ? [r.rateLimits] : [];
  const bars = [];
  const lines = [];
  let plan = '';
  let credits = null;
  let reached = '';
  for (const g of groups) {
    if (!g || typeof g !== 'object') continue;
    const scope = g.limitId && g.limitId !== 'codex' ? String(g.limitName || g.limitId).slice(0, 40) : '';
    for (const w of [g.primary, g.secondary]) {
      if (!w || !Number.isFinite(Number(w.usedPercent))) continue;
      bars.push({ minutes: Number(w.windowDurationMins) || null, scope, usedPercent: Number(w.usedPercent), resetsAt: Number(w.resetsAt) ? Number(w.resetsAt) * 1000 : null });
    }
    plan = plan || String(g.planType || '');
    credits = credits || (g.credits && typeof g.credits === 'object' ? g.credits : null);
    if (g.rateLimitReachedType) reached = String(g.rateLimitReachedType).slice(0, 60);
    if (g.spendControlReached) reached = reached || 'spendControl';
  }
  if (credits && (credits.hasCredits || credits.unlimited)) lines.push(credits.unlimited ? { key: 'creditsUnlimited' } : { key: 'credits', value: Math.round(Number(credits.balance) * 100) / 100 });
  const rc = r.rateLimitResetCredits;
  const avail = rc && Array.isArray(rc.credits) ? rc.credits.filter((c) => c && c.status === 'available') : [];
  if (avail.length) lines.push({ key: 'resetCredits', n: Number(rc.availableCount) || avail.length, until: Math.min(...avail.map((c) => Number(c.expiresAt) * 1000 || Infinity)) || null });
  if (reached) lines.push({ key: 'reached', value: reached });
  return { plan, bars, lines, blocked: r.ordinaryUsageAllowed === false };
}

// account/rateLimits/updated during a turn → our 'limit' events: a window 90 % used or more ('warning'), or a
// limit reached ('reached')
export function limitEventsOf(params = {}) {
  const shaped = shapeCodexLimits(params.rateLimits ? { rateLimits: params.rateLimits } : params);
  const out = [];
  const reached = shaped.lines.find((l) => l.key === 'reached');
  for (const b of shaped.bars) {
    if (b.usedPercent >= 100 || (reached && b.usedPercent >= 90)) out.push({ type: 'limit', source: 'codex', label: 'Codex', level: 'reached', minutes: b.minutes, scope: b.scope, usedPercent: b.usedPercent, resetsAt: b.resetsAt });
    else if (b.usedPercent >= 90) out.push({ type: 'limit', source: 'codex', label: 'Codex', level: 'warning', minutes: b.minutes, scope: b.scope, usedPercent: b.usedPercent, resetsAt: b.resetsAt });
  }
  if (reached && !out.some((e) => e.level === 'reached')) out.push({ type: 'limit', source: 'codex', label: 'Codex', level: 'reached', minutes: null, scope: '', usedPercent: null, resetsAt: null });
  return out;
}

export async function usage({ cwd } = {}) {
  if (!bin()) return { state: 'notInstalled' };
  try {
    const r = await withServer((s) => s.request('account/rateLimits/read', {}, 30000), { cwd });
    return { state: 'ok', source: 'codex app-server · account/rateLimits/read', ...shapeCodexLimits(r) };
  } catch (err) {
    return { state: 'error', error: String(err.message || err).slice(0, 300) };
  }
}

// ── the skills Codex sees in a folder (GUILD → SKILLS "check"; no thread, no turn, no model call) ──
// → [{ name, scope, path }] with the same extra folders a turn gets
export async function seenSkills({ cwd } = {}) {
  if (!bin()) return null;
  const links = linkSkills(cwd, { native: 'agents', tag: 'probe' });
  try {
    return await withServer(
      async (s) => {
        if (links) await s.request('skills/extraRoots/set', { extraRoots: [links.dir] }, 10000).catch(() => {});
        const r = await s.request('skills/list', { cwds: [cwd], forceReload: true }, 30000);
        const out = [];
        for (const e of (r && r.data) || []) for (const k of e.skills || []) out.push({ name: String(k.name || ''), scope: String(k.scope || ''), path: String(k.path || '') });
        return out;
      },
      { cwd },
    );
  } finally {
    if (links) setTimeout(() => links.dispose(), 2000);
  }
}

// ── models: model/list, all pages ───────────────────────────────────────
export function listModels({ cwd } = {}) {
  if (!bin()) return Promise.resolve([]);
  return withServer(
    async (s) => {
      const out = [];
      let cursor = null;
      for (let page = 0; page < 10; page++) {
        const r = await s.request('model/list', { limit: 100, includeHidden: false, ...(cursor ? { cursor } : {}) }, 30000);
        for (const m of r.data || []) {
          if (m.hidden) continue;
          const efforts = (m.supportedReasoningEfforts || []).map((e) => String(e.reasoningEffort || e)).filter(Boolean);
          out.push({
            id: String(m.model || m.id),
            label: String(m.displayName || m.model || m.id),
            description: String(m.description || ''),
            efforts: efforts.length ? efforts : null,
            vision: !Array.isArray(m.inputModalities) || m.inputModalities.includes('image'),
            isDefault: !!m.isDefault,
          });
        }
        cursor = r.nextCursor || null;
        if (!cursor) break;
      }
      // the default model first, like the CLI shows it
      return out.sort((a, b) => Number(b.isDefault) - Number(a.isDefault));
    },
    { cwd },
  );
}

// ── one turn ─────────────────────────────────────────────────────────────
// our content (string or text / image_url parts) → Codex input items; images go through temp
// files (localImage), which are removed when the turn ends
function toInput(content, tempFiles) {
  if (!Array.isArray(content)) return [{ type: 'text', text: String(content || '') }];
  const items = [];
  const texts = [];
  for (const p of content) {
    if (p && p.type === 'image_url') {
      const m = String((p.image_url && p.image_url.url) || '').match(/^data:image\/([\w.+-]+);base64,(.+)$/);
      if (!m) continue;
      const file = path.join(os.tmpdir(), `crunch-code-${crypto.randomBytes(6).toString('hex')}.${m[1].replace(/[^\w]/g, '') || 'png'}`);
      fs.writeFileSync(file, Buffer.from(m[2], 'base64'));
      tempFiles.push(file);
      items.push({ type: 'localImage', path: file });
    } else if (p && p.type === 'text') {
      texts.push(String(p.text || ''));
    }
  }
  return [...items, { type: 'text', text: texts.join('\n') }];
}

const headline = (s) => {
  const line = String(s || '').split('\n').find((l) => l.trim()) || '';
  return line.length > 70 ? `${line.slice(0, 69)}…` : line;
};
// ALWAYS is answered "accept" (this once) for commands and file changes alike: Codex's "acceptForSession" would
// stop it from asking for the rest of the session, past our ALWAYS list and the prohibitions
const DECISION = { allow: 'accept', always: 'accept', deny: 'decline' };

function nullableSchema(sub) {
  if (sub.type && !sub.enum && !sub.properties && !sub.items && !sub.anyOf && !sub.oneOf && !Object.hasOwn(sub, 'const')) {
    const types = [].concat(sub.type);
    return types.includes('null') ? sub : { ...sub, type: [...types, 'null'] };
  }
  return { anyOf: [sub, { type: 'null' }] };
}

// Keep the caller's schema intact for validation and for other harnesses.
export function toCodexOutputSchema(schema) {
  let open = false;
  function convert(node) {
    if (!node || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map(convert);
    const out = { ...node };
    const props = node.properties;
    if (node.additionalProperties === true || typeof node.additionalProperties === 'object') open = true;
    if ([].concat(node.type).includes('object') || Object.hasOwn(node, 'properties')) {
      if (!props || typeof props !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(props))) {
        open = true;
        return node;
      }
      const required = new Set(node.required || []);
      out.additionalProperties = false;
      out.required = Object.keys(props);
      out.properties = Object.fromEntries(Object.entries(props).map(([key, child]) => {
        const sub = convert(child);
        return [key, required.has(key) ? sub : nullableSchema(sub)];
      }));
    }
    for (const key of ['items', 'anyOf', 'oneOf']) {
      if (Object.hasOwn(node, key)) out[key] = convert(node[key]);
    }
    return out;
  }
  const result = convert(schema);
  return open ? null : result;
}

// what Codex can do for the prohibitions (server/prohibitions.js): it asks only for what leaves its read-only
// sandbox (no hook for reads), a decline carries no words, and resuming with updated developerInstructions
// does not change the current history until compaction (sessions.js sends changed prohibitions in a notice).
// For the backstage model (server/backstage.js): answers in a JSON schema (outputSchema), tools off (NO_TOOLS).
// Skills (server/skills/): it reads .agents/skills itself and takes a folder of links to the others with
// skills/extraRoots/set ('roots')
// Instructions sent while a turn runs (steer): turn/steer adds user input to the running turn. Checked on Codex 0.172
// without a model call (`codex app-server generate-json-schema`: ClientRequest lists turn/steer; TurnSteerParams
// { threadId, expectedTurnId (must be the running turn), input: UserInput[] } → { turnId }; the errors it names are
// activeTurnNotSteerable (a review or compact turn), activeTurnOutputSchemaMismatch and emptyInput). Codex keeps the
// input for the running turn and hands it to the model with its next request. A turn with an output schema (the
// orchestrator's planner / reviewer) is never steered
// Choice cards (server/questions.js): its request_user_input tool comes as the server request
// item/tool/requestUserInput, answered { answers: { <question id>: { answers: [...] } } }. Codex 0.172 offers the tool
// in Default mode (the one we use) only with the feature default_mode_request_user_input (under development, off by
// default; -c features.default_mode_request_user_input=true turns it on), and sends the request only to a client
// that initialized with capabilities.experimentalApi. Both checked on Codex 0.172 without a model call (codex
// features list; experimentalFeature/list after initialize). A turn nobody can answer (a RAID worker, a Swarm agent,
// the backstage model) gets neither, so the tool is not offered
export const CAPS = { preToolHook: false, reasons: false, instructionsEachTurn: false, structured: 'schema', toolsOff: true, skills: 'roots', steer: true, ask: 'request' };
export const ASK_FEATURE = 'features.default_mode_request_user_input=true';

async function branchExists(cwd, name) {
  if (!cwd || !name) return false;
  const local = await git(['show-ref', '--verify', '--quiet', `refs/heads/${name}`], { cwd });
  if (local.code === 0) return true;
  const remote = await git(['show-ref', '--verify', '--quiet', `refs/remotes/${name}`], { cwd });
  return remote.code === 0;
}

// /review [target] → Codex app-server ReviewTarget (v2/ReviewTarget.ts):
//   empty → uncommittedChanges; an existing git branch name → baseBranch; anything else → custom
export async function resolveReviewTarget(raw, { cwd = null, hasBranch = null } = {}) {
  const text = String(raw || '').trim();
  if (!text) return { type: 'uncommittedChanges' };
  if (!/\s/.test(text) && !/^[./~]|\.\./.test(text)) {
    const isBranch = hasBranch ? await hasBranch(text) : await branchExists(cwd, text);
    if (isBranch) return { type: 'baseBranch', branch: text };
  }
  return { type: 'custom', instructions: text };
}

// the backstage model's thread: no shell, no web search, no apps, and every MCP server and plugin of the user's own
// Codex config turned off (config overrides on thread/start; Codex 0.172 takes them and names any it does not
// know in a configWarning). apply_patch stays, but it asks (read-only sandbox) and every question is refused.
export function noToolsConfig(home = process.env.CODEX_HOME || path.join(os.homedir(), '.codex')) {
  const config = { features: { shell_tool: false, apps: false, web_search_request: false }, web_search: 'disabled', mcp_servers: {}, plugins: {} };
  let text = '';
  try {
    text = fs.readFileSync(path.join(home, 'config.toml'), 'utf8');
  } catch {
    return config;
  }
  // [mcp_servers.name] / [mcp_servers."name"] and [plugins."name"] (not their sub-tables such as .env)
  for (const m of text.matchAll(/^\s*\[\s*(mcp_servers|plugins)\.("([^"]+)"|([A-Za-z0-9_-]+))\s*\]\s*$/gm)) {
    const name = m[3] || m[4];
    if (name) config[m[1]][name] = { enabled: false };
  }
  return config;
}

// Words about the sandbox, added to developerInstructions for threads with tools (TODO tda0676).
// Codex runs a shell command in its read-only sandbox (thread/start sandbox, turn/start sandboxPolicy below) unless the
// model asks for escalated permissions; only then does it ask us (item/commandExecution/requestApproval: a BOSS, or
// the session's permission mode). Without these words the model tries a test run in the sandbox first. In the
// Swarm runs of 2026-12-07 (Codex 0.172, Windows) every first `npm test` failed there (exit 1, no output); the model
// then looked for the reason (Get-Command npm, package.json, `node test/run.mjs` → EPERM: lstat 'C:\Users\<name>')
// and asked for escalation 23.6 s and 26.4 s after the first try, and one agent took the failure for a failing
// test. On Windows node can't start in that sandbox: its user can't read the user's folder above the work folder,
// and node reads every folder of its script's path at start. pwsh, git and reading files work there.
// The words change nothing that is allowed: the sandbox stays read-only, and an escalated command is still asked.
export function sandboxWords(platform = process.platform) {
  const lines = [
    '# Shell commands (Crunch Code)',
    'Your shell commands run in a read-only sandbox without network access, unless you ask for escalated permissions for the command. Reading files, searching and read-only git commands (status, diff, log) work in the sandbox: run them without escalation.',
    'A command that writes files or needs the network fails in the sandbox: a build, a test run, an install, a formatter that writes, a dev server, git commit. Ask for escalated permissions for such a command on the first try, with a one-line justification. Do not try it in the sandbox first. The user or the session\'s permission mode then answers, as for every change.',
  ];
  if (platform === 'win32') lines.push('On this Windows computer, node, npm, npx and everything started through them (npm test, test runners, build scripts) cannot start in the sandbox at all: they fail with EPERM or exit 1 with no output. Always ask for escalated permissions for them. An exit 1 with no output from such a command in the sandbox is not a test result.');
  return lines.join('\n');
}

// runTurn({ messages, emit, signal, approve, workspace, model, effort, appendSystemPrompt,
//           resume, onSession, jsonSchema }) — resolves when the turn is over
// scratch: the session's scratch folder (named in appendSystemPrompt; its paths count as inside)
// notice: a pending reminder (sessions.js harnessNotice) or plain text for a direct caller
// inbox: the instructions sent while the turn runs (sessions.js), or null: each goes to the running turn with
// turn/steer (see CAPS); one Codex refuses goes back to the inbox with the rest (sessions.js makes them the next turn)
// env: variables added to the app-server's environment (a Swarm agent's ports and name; Codex's
// shell_environment_policy decides which of them its commands get: docs/kernel.md)
// ask: the session's choice cards (sessions.js ask); see CAPS
// skillCall: { name, path } — the person called a skill by name (/<name>, server/skills/command.js): it goes first as
// Codex's own skill input ({ type: 'skill', name, path }: path is its SKILL.md), so Codex loads it as it does for $name
// Non-destructive conversation rewind via Codex app-server `thread/fork` (v2/ThreadForkParams.ts):
// creates a new thread containing only turns strictly before `beforeTurnId`, leaving the original thread untouched.
export async function forkThread({ workspace, threadId, beforeTurnId } = {}) {
  if (!bin() || !threadId || !beforeTurnId) return { threadId: null, error: 'missing params' };
  try {
    return await withServer(
      async (s) => {
        const r = await s.request('thread/fork', { threadId, beforeTurnId, cwd: workspace || process.cwd(), ...POLICY, sandbox: 'read-only', excludeTurns: true }, 30000);
        const id = r && r.thread && r.thread.id ? String(r.thread.id) : null;
        return id ? { threadId: id } : { threadId: null, error: 'fork returned no thread id' };
      },
      { cwd: workspace || process.cwd() },
    );
  } catch (err) {
    return { threadId: null, error: String((err && err.message) || err).slice(0, 200) };
  }
}

export async function runTurn({ messages, emit, signal, approve, workspace, model, effort, appendSystemPrompt, resume, forkSession = false, onSession, onCheckpoint = null, jsonSchema = null, equipKit = null, scratch = null, notice = '', carryHistory = null, noTools = false, skills = true, inbox = null, env = null, ask = null, skillCall = null, _listProcs = null, _abortFallbackMs = 4000, _onServer = null }) {
  const mouse = noTools ? null : equipKit?.mouseHistory?.(emit);
  emit = searchEvents(equipKit, mouse?.emit || emit);
  const b = bin();
  if (!b) throw new Error('Codex (codex) is not installed');
  const last = messages[messages.length - 1];
  const tempFiles = [];
  // the session's equipment as MCP servers Codex runs itself, asking before every use (prompt)
  const cx = equipKit && !noTools ? equipKit.codexConfig() : null;
  const asEquip = (server, tool) => (cx && (cx.ids.includes(server) || (server === 'crunch-search' && cx.ids.includes('crunch_search')) || (server === 'crunch-mouse' && cx.ids.includes('crunch_mouse')) || (server === 'crunch-sh' && cx.ids.includes('crunch_sh'))) ? equipKit.resolve(`${server}/${tool}`) : null);
  // its request_user_input, only where someone answers (CAPS)
  const asks = !!ask && !noTools && !jsonSchema;
  // (CRUNCH_SCRATCH: the session's scratch folder, for the commands it runs; scripts/lib/cdp.mjs keeps a test
  // browser's profile there)
  const s = new AppServer(b, { cwd: workspace, extraArgs: [...(cx ? cx.args : []), ...(asks ? ['-c', ASK_FEATURE] : [])], env: cx || env || scratch ? { ...(env || {}), ...(cx ? cx.env : {}), ...(scratch ? { CRUNCH_SCRATCH: scratch } : {}) } : null, experimental: asks });
  if (_onServer) _onServer(s);
  const links = !noTools && skills !== false ? linkSkills(workspace, { native: 'agents', tag: scratch ? path.basename(scratch) : '' }) : null;
  if (links) {
    s.exited.then(() => links.dispose());
    s.child.once('error', () => links.dispose());
  }
  let step = 0;
  let prefillOpen = false;
  let thinkingOpen = false;
  let needStep = false;
  let threadId = null;
  let activeThreadId = null;
  const subTurns = new Map(); // childThreadId -> childTurnId
  const isMainThread = (p) => !activeThreadId || !p || !p.threadId || p.threadId === activeThreadId;
  const scopedItemId = (p, id) => (!isMainThread(p) && p && p.threadId ? `${p.threadId}:${id}` : id);
  let turnId = null;
  const interrupt = (threadId, turnId) => s.request('turn/interrupt', { threadId, turnId }, 5000).catch(() => {});
  const interruptTurns = () => {
    const mainTid = activeThreadId || threadId;
    if (mainTid && turnId) interrupt(mainTid, turnId);
    for (const [subTid, subTurnId] of subTurns) interrupt(subTid, subTurnId);
    return !!(mainTid && turnId);
  };
  let checkpointReported = false;
  const reportCheckpoint = () => {
    if (checkpointReported || !onCheckpoint || !threadId || !turnId) return;
    checkpointReported = true;
    onCheckpoint({ harness: ID, threadId, turnId });
  };
  let finalText = '';
  let usage = null;
  // its compaction: the context's size from the last token usage, and the CRUNCH line at work (its item id)
  const compactAsk = !noTools && !jsonSchema ? compactCommand(last && last.content) : null;
  const reviewAsk = !noTools && !jsonSchema && !compactAsk ? reviewCommand(last && last.content) : null;
  const compactTrigger = compactAsk ? 'manual' : 'auto';
  let compactDone = false;
  let ctxUsed = 0;
  let ctxWindow = 0;
  let crunchItem = null;
  let crunchSaid = false; // the line of the last compaction is done (thread/compacted may follow its item)
  const limitsSaid = new Set(); // a limit notice is said once per turn (per level and window)
  let failed = null;
  let done = null;
  const items = new Map(); // item id → item (fileChange diffs for their approval card)
  const streamedMessages = new Set();
  const turnOver = new Promise((resolve) => (done = resolve));
  // The app-server can finish before a choice arrives. Close the cards before closing stdin.
  const questions = new AbortController();
  // the outcome guard (server/outcome.js; O4), when the session gives it: a command Codex asks to run (escalated out of
  // its read-only sandbox) gets its files looked at before (after the approval) and after (item/completed). A command
  // the sandbox runs without asking cannot write, so it gets no window. A protected file changed: turn/interrupt, and
  // the warning waits (turn-guard.js)
  const guard = turnGuard({
    outcome: approve && approve.outcome && !noTools ? approve.outcome : null,
    signal,
    emit,
    label: 'Codex',
    stop: interruptTurns,
  });

  // instructions during the turn → turn/steer, one at a time, once the turn has its id
  // Codex rejects turn/steer on review and compact turns (NonSteerableTurnKind = "review" | "compact")
  const steerInbox = inbox && !jsonSchema && !noTools && !compactAsk && !reviewAsk ? inbox : null;
  if (!steerInbox) inbox?.closeNotices?.();
  let steerOff = false; // the turn is over, or Codex refused one: what comes now waits for the next turn
  let steering = Promise.resolve();
  const writeSteer = () => {
    if (!steerInbox || steerOff || !threadId || !turnId || !steerInbox.size) return;
    steering = steering.then(async () => {
      if (steerOff || !steerInbox.size) return;
      const expectedTurnId = turnId;
      await sendOneByOne(
        steerInbox,
        () => !steerOff && turnId === expectedTurnId && !s.closed && canWriteStdin(s.child.stdin) && !signal?.aborted,
        (it) => s.request('turn/steer', { threadId, expectedTurnId, input: toInput(it.content, tempFiles) }, 15000),
        (it) => emit({ type: 'steer.read', ids: [it.id] }),
        () => { steerOff = true; steerInbox.closeNotices?.(); },
      );
    });
  };
  const offPush = steerInbox ? steerInbox.onPush(writeSteer) : () => {};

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

  const toolCallFor = (item) => {
    if (item.type === 'collabAgentToolCall') {
      const args = {};
      if (item.model) args.model = item.model;
      if (item.reasoningEffort) args.effort = item.reasoningEffort;
      if (Array.isArray(item.receiverThreadIds) && item.receiverThreadIds.length) args.agents = item.receiverThreadIds.length;
      if (item.prompt) args.prompt = String(item.prompt).slice(0, 200);
      return { name: `subagent:${item.tool || 'call'}`, args };
    }
    if (item.type === 'commandExecution') return { name: 'shell', args: { command: item.command, cwd: item.cwd } };
    if (item.type === 'fileChange') return { name: 'apply_patch', args: { files: (item.changes || []).map((c) => c.path) } };
    if (item.type === 'mcpToolCall') return { name: `${item.server || 'mcp'}:${item.tool || 'tool'}`, args: item.arguments || {} };
    if (item.type === 'webSearch') return { name: 'web_search', args: { query: item.query || '' } };
    if (item.type === 'imageGeneration') return { name: 'image_gen', args: { prompt: item.revisedPrompt || '' } };
    if (item.type === 'imageView') return { name: 'view_image', args: { path: item.path || '' } };
    return null;
  };
  const called = new Set(); // tool items whose card is out (view_image may arrive only as item/completed)
  const callCard = (item, call) => {
    called.add(item.id);
    const eq = item.type === 'mcpToolCall' ? asEquip(item.server, item.tool) : null;
    mouse?.note(item.id, eq);
    emit({ type: 'tool.call', id: item.id, name: eq ? eq.full : call.name, args: JSON.stringify(shownEquipmentArgs(mouse, eq, call.args)), ...(eq ? { equip: eq.equip, card: eq.card } : {}) });
  };

  s.onNotify = (msg) => {
    const p = msg.params || {};
    switch (msg.method) {
      case 'turn/started':
        if (!isMainThread(p)) {
          if (p.threadId && p.turn && p.turn.id) {
            subTurns.set(p.threadId, p.turn.id);
            if (politeReady || (guard && guard.hit)) interrupt(p.threadId, p.turn.id);
          }
          break;
        }
        if (p.turn && p.turn.id) {
          turnId = p.turn.id;
          reportCheckpoint();
          if (politeReady) sendPolite();
        }
        break;
      case 'item/started': {
        const item = p.item || {};
        if (item.id != null) items.set(scopedItemId(p, item.id), item);
        if (!isMainThread(p)) break;
        if (item.type === 'contextCompaction') {
          crunchItem = String(item.id || 'cx');
          crunchSaid = false;
          emit(crunchEvent({ id: `cx-${crunchItem}`, phase: 'start', by: 'Codex', trigger: compactTrigger, before: ctxUsed, limit: ctxWindow }));
          break;
        }
        // a reasoning item: the model is thinking, even when no summary text follows
        if (item.type === 'reasoning') {
          endPrefill();
          if (!thinkingOpen) {
            thinkingOpen = true;
            emit({ type: 'thinking.start' });
          }
          break;
        }
        const call = toolCallFor(item);
        if (call) {
          endPrefill();
          closeThinking();
          callCard(item, call);
        }
        break;
      }
      case 'item/agentMessage/delta':
        if (!isMainThread(p)) break;
        if (!p.delta) break;
        streamedMessages.add(p.itemId);
        endPrefill();
        closeThinking();
        emit({ type: 'text.delta', text: p.delta });
        break;
      case 'item/reasoning/summaryTextDelta':
      case 'item/reasoning/textDelta':
        if (!isMainThread(p)) break;
        if (!p.delta) break;
        endPrefill();
        thinkingOpen = true;
        emit({ type: 'thinking.delta', text: p.delta });
        break;
      case 'item/completed': {
        const item = p.item || {};
        const key = scopedItemId(p, item.id);
        const was = items.get(key) || {};
        const merged = { ...was, ...item };
        if (item.id != null) items.set(key, merged);
        if (guard && merged.type === 'commandExecution' && guard.has(key)) guard.after(key);
        if (merged.type === 'fileChange' && merged.status === 'completed') {
          for (const c of merged.changes || []) if (c && c.path) noteWrite(path.resolve(workspace, String(c.path)), { by: 'edit' });
        }
        if (!isMainThread(p)) break;
        if (item.type === 'contextCompaction') {
          emit(crunchEvent({ id: `cx-${crunchItem || item.id || 'cx'}`, phase: 'done', by: 'Codex', trigger: compactTrigger, before: ctxUsed, limit: ctxWindow }));
          crunchItem = null;
          crunchSaid = true;
          compactDone = true;
        } else if (item.type === 'exitedReviewMode') {
          const rev = String(merged.review || '').trim();
          if (rev && !finalText) {
            endPrefill();
            closeThinking();
            finalText = rev;
            emit({ type: 'text.delta', text: rev });
          }
        } else if (item.type === 'agentMessage') {
          finalText = String(merged.text || finalText);
          closeThinking();
          // Codex 0.177.3 ItemCompletedNotification: AsyncUserInputQuestion has a title and
          // optional string choices. This notification has no RPC request id to answer.
          if (asks && Array.isArray(merged.questions)) {
            const shown = merged.questions.filter((q) => typeof q?.title === 'string' && q.title.trim()).map((q) => ({
              question: q.title,
              options: (Array.isArray(q.options) ? q.options : []).filter((s) => typeof s === 'string' && s.trim()).map((label) => ({ label })),
            }));
            if (shown.length) {
              endPrefill();
              const context = streamedMessages.has(item.id) ? '' : String(merged.text || '').trim();
              emit({ type: 'question.display', id: item.id, source: 'codex', questions: shown, ...(context && !shown.some((q) => q.question === context) ? { title: context } : {}) });
            }
          }
        } else if (item.type === 'reasoning') {
          closeThinking();
        } else if (toolCallFor(merged)) {
          if (!called.has(item.id)) {
            endPrefill();
            closeThinking();
            callCard(merged, toolCallFor(merged));
          }
          let ok = merged.status === 'completed' && (merged.type !== 'commandExecution' || merged.exitCode === 0 || merged.exitCode == null);
          if (mouse && merged.type === 'mcpToolCall') {
            if (!was.server || !was.tool) mouse.note(item.id, asEquip(merged.server, merged.tool));
            const blocks = merged.result?.content;
            const record = mouse.result(item.id, ok && !merged.error && !merged.result?.isError, blocks?.[0]?.text,
              !merged.error && blocks?.length === 1 && blocks[0]?.type === 'text');
            if (record) {
              emit(record);
              needStep = true;
              break;
            }
          }
          let summary = merged.status || 'done';
          let output = '';
          let kept = { images: [], over: 0 }; // pictures the tool handed to the model, kept for the LOG
          if (merged.type === 'commandExecution') {
            output = String(merged.aggregatedOutput || '');
            summary = merged.status === 'declined' ? 'denied by user' : merged.exitCode != null ? `exit ${merged.exitCode}` : merged.status;
          } else if (merged.type === 'fileChange') {
            const n = (merged.changes || []).length;
            summary = merged.status === 'declined' ? 'denied by user' : `${n} file${n === 1 ? '' : 's'} ${merged.status === 'completed' ? 'changed' : merged.status}`;
            // a change to one of the app's key files is shown without its diff (its lines are the file's)
            output = (merged.changes || []).map((c) => (c && c.path && keyShapeOf(path.resolve(workspace, String(c.path))) ? `${c.path}: (not shown: a key file)` : c.diff || c.path)).join('\n');
          } else if (merged.type === 'collabAgentToolCall') {
            const states = merged.agentsStates && typeof merged.agentsStates === 'object' ? Object.entries(merged.agentsStates) : [];
            if (states.length) summary = `${states.length} agent${states.length === 1 ? '' : 's'} · ${summary}`;
            output = states.map(([id, state]) => {
              const message = String(state?.message || '').replace(/\s+/g, ' ').trim().slice(0, 500);
              return `${id}: ${state?.status || 'unknown'}${message ? ' · ' + message : ''}`;
            }).join('\n');
          } else if (merged.type === 'imageGeneration') {
            output = String(merged.revisedPrompt || '');
            summary = merged.savedPath ? path.basename(String(merged.savedPath)) : merged.status || 'done';
          } else if (merged.type === 'mcpToolCall' && merged.result && !merged.error) {
            // an MCP result reads like our own equipment's: its text, and a status of what it holds
            const r = resultText(merged.result);
            output = r.output;
            summary = r.summary;
            kept = keepToolImages(r.pictures);
          } else if (merged.type === 'imageView') {
            // view_image: the picture the model looked at (it has no status; the file being there is the result)
            const file = String(merged.path || '');
            const pic = pictureFromFile(file);
            if (pic && !pic.over) kept = keepToolImages([pic]);
            else if (pic) kept = { images: [], over: 1 };
            ok = !!pic;
            output = file;
            summary = pic ? path.basename(file) : 'no such image';
          } else if (merged.type === 'mcpToolCall' && merged.error) {
            output = String(merged.error.message || 'failed');
            summary = /rejected/i.test(output) ? 'denied by user' : output.slice(0, 60);
          } else {
            output = JSON.stringify(merged.result || merged.error || '', null, 1);
          }
          const images = merged.type === 'imageGeneration' && merged.savedPath ? [String(merged.savedPath)] : undefined;
          emit({ type: 'tool.result', id: item.id, ok: ok || !!images, summary, output: output.slice(0, 4000), ...(images ? { images } : imageFields(kept)) });
          needStep = true; // the model reads the result next
        }
        break;
      }
      case 'thread/tokenUsage/updated': {
        if (!isMainThread(p)) break;
        usage = (p.tokenUsage && (p.tokenUsage.last || p.tokenUsage.total)) || usage;
        const last = (p.tokenUsage && p.tokenUsage.last) || {};
        ctxUsed = Number(last.totalTokens) || (Number(last.inputTokens) || 0) + (Number(last.outputTokens) || 0) || ctxUsed;
        ctxWindow = Number(p.tokenUsage && p.tokenUsage.modelContextWindow) || ctxWindow;
        break;
      }
      // the older notice of a compaction: a line of its own only when no contextCompaction item said it
      case 'thread/compacted':
        if (!isMainThread(p)) break;
        if (!crunchItem && !crunchSaid) emit(crunchEvent({ id: `cx-t${Date.now().toString(36)}`, phase: 'done', by: 'Codex', trigger: compactTrigger, before: ctxUsed, limit: ctxWindow }));
        crunchSaid = false;
        compactDone = true;
        break;
      case 'account/rateLimits/updated':
        for (const lim of limitEventsOf(p)) {
          const k = `${lim.level}|${lim.minutes}|${lim.scope}`;
          if (limitsSaid.has(k)) continue;
          limitsSaid.add(k);
          emit(lim);
        }
        break;
      case 'error':
        if (!isMainThread(p)) break;
        if (p.willRetry) break;
        failed = String((p.error && p.error.message) || 'Codex reported an error');
        break;
      case 'turn/completed': {
        if (!isMainThread(p)) {
          if (p.threadId) subTurns.delete(p.threadId);
          break;
        }
        questions.abort();
        const turn = p.turn || {};
        steerOff = true;
        steerInbox?.closeNotices?.();
        if (turn.status === 'failed') failed = failed || String((turn.error && turn.error.message) || 'Codex turn failed');
        // (the outcome guard's own interrupt is no failure: its LOG line says why, turn-guard.js)
        if (turn.status === 'interrupted' && !(signal && signal.aborted) && !(guard && guard.hit)) failed = failed || 'Codex stopped the turn';
        done(turn.status || 'completed');
        break;
      }
      default:
        break;
    }
  };

  s.onRequest = async (msg) => {
    const p = msg.params || {};
    if (msg.method === 'item/commandExecution/requestApproval' || msg.method === 'item/fileChange/requestApproval') {
      const isCmd = msg.method === 'item/commandExecution/requestApproval';
      // the outcome guard stopped the turn (a protected file changed): nothing more runs in it
      if (guard && guard.hit) return s.respond(msg.id, { decision: 'decline' });
      const key = scopedItemId(p, p.itemId);
      const item = items.get(key) || items.get(p.itemId) || {};
      let details;
      let tool;
      if (isCmd) {
        tool = 'run_command';
        // the command arrives as its argv joined the sh way (bash -lc '…', powershell -Command '…')
        details = await describeForApproval('run_command', { command: p.command || item.command || '' }, workspace, { dialect: 'posix', roots: scratch ? [scratch] : [] });
        if (p.reason) {
          details.note = String(p.reason);
          details.why = String(p.reason).slice(0, 600);
        }
      } else {
        const changes = p.changes || item.changes || [];
        tool = changes.length === 1 && changes[0].kind && changes[0].kind.type === 'add' ? 'write_file' : 'edit_file';
        const preview = changes.map((c) => `── ${c.path}\n${String(c.diff || '').slice(0, 1500)}`).join('\n').slice(0, 2400);
        // the files it touches (a move: both names) and what it writes, for the prohibitions
        const paths = [];
        for (const c of changes) {
          if (c && c.path) paths.push(path.resolve(workspace, String(c.path)));
          if (c && c.kind && c.kind.move_path) paths.push(path.resolve(workspace, String(c.kind.move_path)));
        }
        const one = changes.length === 1 ? changes[0] : null;
        const change = one && one.kind && one.kind.type === 'add' ? { type: 'whole', before: '', after: String(one.diff || '') } : { type: 'diff', text: changes.map((c) => `── ${c.path}\n${String(c.diff || '')}`).join('\n').slice(0, 16000) };
        details = {
          target: changes.map((c) => c.path).join(', ') || '(files)',
          preview: preview || String(p.reason || ''),
          note: p.reason ? String(p.reason) : changes.length > 1 ? `${changes.length} files` : '',
          risk: changes.some((c) => c.kind && c.kind.type === 'delete') ? 'high' : 'low',
          op: { kind: 'write', paths, cwd: workspace, change },
          ...(p.reason ? { why: String(p.reason).slice(0, 600) } : {}),
        };
      }
      let decision = 'deny';
      try {
        decision = await approve({ id: key || String(msg.id), tool, emit, signal, details });
      } catch {
        decision = 'deny';
      }
      const offered = Array.isArray(p.availableDecisions) ? p.availableDecisions : null;
      // allowed by ALWAYS is answered "accept": our own list (by the command's head, or the tool) decides the next
      // one, not Codex's session memory
      let answer = DECISION[decision] || 'decline';
      if (offered && !offered.includes(answer)) answer = answer === 'acceptForSession' && offered.includes('accept') ? 'accept' : 'decline';
      // the command runs right after this answer: its files before it (the outcome guard; one that writes nothing gets
      // no window). Taken now, after the user's answer (which may have taken minutes)
      if (guard && guard.hit) answer = 'decline'; // (stopped while it was asked)
      if (guard && isCmd && answer !== 'decline' && p.itemId) await guard.before(key, { tool, details });
      // an apply_patch writes right after this answer: its files are an edit's, not a command's (its card noted them
      // when it started, maybe minutes ago; written.js keeps a write for a command window only around its time)
      if (!isCmd && answer !== 'decline') for (const f of (details.op && details.op.paths) || []) noteWrite(f, { by: 'edit' });
      s.respond(msg.id, { decision: answer });
      return;
    }
    // anything else gets the safe "no" (an unanswered request would hang the turn)
    if (msg.method === 'execCommandApproval' || msg.method === 'applyPatchApproval') return s.respond(msg.id, { decision: 'abort' });
    if (msg.method === 'item/permissions/requestApproval') return s.respond(msg.id, { permissions: {}, scope: 'turn', strictAutoReview: true });
    // the model asks the user with choices (request_user_input): a card (server/questions.js). Without anyone to
    // answer, or with nothing to show, an empty answer
    if (msg.method === 'item/tool/requestUserInput') {
      if (!isMainThread(p)) return s.respond(msg.id, { answers: {} });
      if (questions.signal.aborted) return;
      const q = asks ? cleanQuestions(p, 'codex') : null;
      if (!q) return s.respond(msg.id, { answers: {} });
      let answer = { how: 'aborted' };
      try {
        // Codex 0.177.3: isBlocking describes the turn. The RPC still needs the user's actual answer.
        answer = await ask({ id: p.itemId || `ask-${msg.id}`, source: 'codex', title: '', questions: q.questions, isBlocking: p.isBlocking, signal: questions.signal });
      } catch {
        answer = { how: 'aborted' };
      }
      if (!questions.signal.aborted) s.respond(msg.id, codexAnswers(q.questions, answer));
      return;
    }
    if (msg.method === 'mcpServer/elicitation/request') {
      // Codex asking before an MCP tool runs: a BOSS like any other (the equipment's RELIC WARDEN); other
      // elicitations (forms) are declined
      const meta = p._meta || {};
      if (meta.codex_approval_kind !== 'mcp_tool_call') return s.respond(msg.id, { action: 'decline', content: null, _meta: null });
      const eq = asEquip(p.serverName, meta.tool_name);
      // Self-guarded built-in MCP servers (crunch-sh, crunch-mouse): their HTTP MCP endpoints handle approval,
      // prohibitions, and outcome guard once, so accept here without a second BOSS encounter.
      if (eq && eq.selfGuarded) return s.respond(msg.id, { action: 'accept', content: {}, _meta: null });
      const full = eq ? eq.full : `${p.serverName || 'mcp'}/${meta.tool_name || 'tool'}`;
      const details = { target: full, preview: `${full}\n${JSON.stringify(shownEquipmentArgs(mouse, eq, meta.tool_params || {}), null, 2)}`.slice(0, 2000), risk: 'medium', ...(eq ? { equip: eq.equip } : { note: String(p.message || '').slice(0, 200) }) };
      let decision = 'deny';
      try {
        const key = scopedItemId(p, p.itemId || `mcp-${msg.id}`);
        decision = await approve({ id: key, tool: eq ? `use_equipment:${full}` : `mcp:${full}`, emit, signal, details });
      } catch {
        decision = 'deny';
      }
      return s.respond(msg.id, decision === 'deny' ? { action: 'decline', content: null, _meta: null } : { action: 'accept', content: {}, _meta: null });
    }
    return s.respondError(msg.id, -32000, `unsupported request: ${msg.method}`);
  };

  // STOP: the processes under the app-server (one per turn: no other session's) are listed, the turn gets
  // turn/interrupt, and when the app-server has exited (the turn is over, its stdin closed), or 6 s on, whatever of
  // them still runs is stopped (proc-tree.js)
  let politeSent = false;
  let politeReady = false;
  let abortTimer = null;
  const sendPolite = () => {
    if (!politeSent) politeSent = interruptTurns();
  };
  s.onStdinBroken = (err) => {
    failed = failed || err.message;
    done('failed');
  };
  const onAbort = () => {
    questions.abort();
    s.stopping = stopTurnTree(s.child, {
      graceMs: 6000,
      polite: () => {
        politeReady = true;
        sendPolite();
        if (!s.closed) {
          clearTimeout(abortTimer);
          abortTimer = setTimeout(() => {
            sendPolite();
            done('interrupted');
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
    await s.handshake();
    // the skills Codex does not find by itself (server/skills/): one folder of links to them (the repository's
    // .crunch-code/skills, DATA_DIR/skills, .claude/skills; one per name), for this process only (an older Codex
    // without the method: nothing happens). The links go when the process has ended
    if (links) await s.request('skills/extraRoots/set', { extraRoots: [links.dir] }, 10000).catch(() => {});
    // Each app-server needs the instructions to rebuild developer context on compaction, including /compact.
    // On ordinary resumes Codex keeps the existing history without appending another copy (CLI 0.177.3).
    const developerInstructions = [appendSystemPrompt, noTools ? '' : sandboxWords()].filter(Boolean).join('\n\n');
    const threadOptions = { cwd: workspace, ...POLICY, sandbox: 'read-only', ...(developerInstructions ? { developerInstructions } : {}) };
    const ephemeralFork = !!(resume && forkSession && noTools);
    let opened = null;
    if (resume) {
      if (forkSession) {
        try {
          const r = await s.request('thread/fork', {
            threadId: resume,
            ...threadOptions,
            ...(model && model !== 'default' ? { model } : {}),
            ...(noTools ? { ephemeral: true, config: noToolsConfig() } : {}),
            excludeTurns: true,
          }, 30000);
          // Never run a forked turn on the original thread id.
          if (r && r.thread && r.thread.id && r.thread.id !== resume) opened = r;
        } catch {
          opened = null; // thread/fork failed or unsupported: fall back to thread/start + carryHistory
        }
      } else {
        try {
          opened = await s.request('thread/resume', { threadId: resume, ...threadOptions, excludeTurns: true });
        } catch {
          opened = null; // the old thread is gone: start a new one
        }
      }
    }
    const resumed = !!opened;
    if (compactAsk) {
      if (!opened) {
        emit(crunchEvent({ id: `cx-none-${Date.now().toString(36)}`, phase: 'none', by: 'Codex', trigger: 'manual' }));
        emit({ type: 'notice', level: 'info', key: 'srv.notice.codexCompactNoThread', message: 'There is no Codex conversation to compact yet. Send a message first.' });
        endPrefill();
        closeThinking();
        emit({ type: 'step.end', step });
        emit({ type: 'turn.end', messages: [] });
        return;
      }
      threadId = opened.thread && opened.thread.id;
      activeThreadId = threadId;
      if (threadId && onSession) onSession(threadId, { fresh: false });
      if (compactAsk.focus) {
        emit({ type: 'notice', level: 'info', key: 'srv.notice.codexCompactNoFocus', message: 'Codex /compact does not accept custom focus instructions. Compacting the conversation as usual.' });
      }
      if (signal && signal.aborted) throw new Error('aborted');
      await s.request('thread/compact/start', { threadId }, 60000);
      const status = await Promise.race([turnOver, s.exited.then((code) => (failed = failed || `Codex stopped (exit ${code}) ${s.stderr.trim().split('\n').slice(-2).join(' ')}`.trim()), 'failed')]);
      if (guard && !(signal && signal.aborted)) await guard.settle();
      endPrefill();
      closeThinking();
      if (usage) emit({ type: 'usage', prompt: usage.inputTokens || 0, completion: usage.outputTokens || 0, cacheHit: usage.cachedInputTokens || 0, reasoning: usage.reasoningOutputTokens || null });
      emit({ type: 'step.end', step });
      if (signal && signal.aborted) throw new Error('aborted');
      if (failed || status === 'failed') {
        emit(crunchEvent({ id: crunchItem ? `cx-${crunchItem}` : `cx-fail-${Date.now().toString(36)}`, phase: 'failed', by: 'Codex', trigger: 'manual', reason: failed || 'Codex compact failed' }));
        emit({ type: 'error', message: failed || 'Codex compact failed' });
      } else {
        // Compaction rebuilt the developer instructions, but there was no turn/start for the one-time notices.
        notice?.rulesApplied?.();
        if (!compactDone) emit(crunchEvent({ id: crunchItem ? `cx-${crunchItem}` : `cx-m-${Date.now().toString(36)}`, phase: 'done', by: 'Codex', trigger: 'manual', before: ctxUsed, limit: ctxWindow }));
        emit({ type: 'turn.end', messages: [] });
      }
      return;
    }
    if (!opened) opened = await s.request('thread/start', { ...threadOptions, ...(model && model !== 'default' ? { model } : {}), threadSource: 'user', ...(noTools ? { ephemeral: true, config: noToolsConfig() } : {}) });
    threadId = opened.thread && opened.thread.id;
    activeThreadId = threadId;
    // fresh: the thread asked for could not be resumed, this one is new (the prompt below is read after this call:
    // GameMaster's turn may still put its earlier conversation in front of it, sessions.js)
    if (threadId && onSession && !ephemeralFork) onSession(threadId, { fresh: !!resume && !resumed });
    if (reviewAsk) {
      const target = await resolveReviewTarget(reviewAsk.target, { cwd: workspace });
      if (signal && signal.aborted) throw new Error('aborted');
      const started = await s.request('review/start', { threadId, target, delivery: 'inline' }, 60000);
      if (started && started.reviewThreadId) activeThreadId = started.reviewThreadId;
      turnId = started.turn && started.turn.id;
      if (politeReady) sendPolite();
      reportCheckpoint();
    } else {
      const input = toInput(last && last.content, tempFiles);
      if (skillCall && skillCall.name && skillCall.path) input.unshift({ type: 'skill', name: String(skillCall.name), path: String(skillCall.path) });
      const earlier = carryHistory?.(resumed);
      if (earlier) input.unshift({ type: 'text', text: earlier });
      // A resumed thread can predate enabling search. Its developer instructions
      // are reused until compaction, so name the current server in this turn too.
      const search = resumed && searchKitActive(equipKit) && cx?.ids.includes('crunch_search');
      const reminder = [notice?.text ?? notice, search && searchInstructions(ID)].filter(Boolean).join('\n');
      if (reminder) input.unshift({ type: 'text', text: `<system-reminder>\n${reminder}\n</system-reminder>` });
      const codexSchema = jsonSchema ? toCodexOutputSchema(jsonSchema) : null;
      if (signal && signal.aborted) throw new Error('aborted');
      const started = await s.request('turn/start', {
        threadId,
        input,
        ...POLICY,
        sandboxPolicy: { type: 'readOnly' },
        ...(model && model !== 'default' ? { model } : {}),
        ...(effort && effort !== 'off' ? { effort } : {}),
        ...(codexSchema ? { outputSchema: codexSchema } : {}),
      });
      // Once the prompt was accepted, a later error in the answer must not resend the reminder.
      notice?.sent?.();
      turnId = started.turn && started.turn.id;
      if (politeReady) sendPolite();
      reportCheckpoint();
      writeSteer(); // instructions that came before the turn had its id
    }
    const status = await Promise.race([turnOver, s.exited.then((code) => (failed = failed || `Codex stopped (exit ${code}) ${s.stderr.trim().split('\n').slice(-2).join(' ')}`.trim()), 'failed')]);
    // the outcome guard's looks (and a warning still waiting) end before the turn does (stopped: once its processes
    // are gone, below)
    if (guard && !(signal && signal.aborted)) await guard.settle();
    endPrefill();
    closeThinking();
    if (usage) emit({ type: 'usage', prompt: usage.inputTokens || 0, completion: usage.outputTokens || 0, cacheHit: usage.cachedInputTokens || 0, reasoning: usage.reasoningOutputTokens || null });
    emit({ type: 'step.end', step });
    if (signal && signal.aborted) throw new Error('aborted');
    if (failed || status === 'failed') emit({ type: 'error', message: failed || 'Codex turn failed' });
    else emit({ type: 'turn.end', messages: [{ role: 'assistant', content: finalText || headline(finalText) }] });
  } catch (err) {
    throw mouse ? mouse.error(err) : err;
  } finally {
    questions.abort();
    if (signal) signal.removeEventListener('abort', onAbort);
    steerOff = true;
    offPush();
    if (s.stopping && s.stopping.listed) await s.stopping.listed;
    clearTimeout(abortTimer);
    s.close();
    // stopped: the turn ends once what it started is gone too
    await settleStop(s.stopping);
    // what a command changed before the turn ended another way (a STOP puts a protected file back without asking)
    if (guard) await guard.settle().catch(() => {});
    // a steer still on its way: its answer (or the process's end) puts it back in the inbox before the turn ends
    await steering;
    for (const f of tempFiles) fs.rmSync(f, { force: true });
  }
}
