// The ACP agents (server/harness/acp-list.js) as harness modules: the same shape as gemini.js and grok.js
// (ID, LABEL, INSTALL_HINT, LOGIN_METHODS, CAPS, status, login, logout, listModels, runTurn, usage?), made from one
// line each. Their turns run through server/harness/acp.js like Gemini CLI's and Grok Build's.
// Added for each one:
//   TRIAL    true for trial agents (shown with a "trial" mark); false for promoted regular harnesses (Antigravity)
//   MISSING  what does not work with it yet, for the screens: 'usage' (no official way read), 'steer' (an instruction
//            sent while a turn runs waits for the next turn), 'crunch' (its compaction is not shown in the LOG),
//            'crunchAuto' (only its /compact is shown: its own automatic compaction sends no notice), 'equip' (the
//            session's equipment is not handed to it). acp-list.js `works` takes items off
//   HELPER   false: never used for Crunch Code's own jobs (server/orchestrator/structured.js askJson refuses it). No
//            line says so now. Antigravity's terms (antigravity.google/terms, section 6, 2026-12-01) allow calling the
//            agent as a tool or subagent from another harness and forbid only a raw model proxy for another program's
//            agent loop or inference backend; a RAID's planner / reviewer, the forge and the backstage model hand a job
//            to the whole `agy acp` agent (its own loop, tools and permission asks), which is the allowed side
//   BACKSTAGE 'chosen' (the person may pick it as the backstage model in GUILD → SETTINGS / SETUP) · 'auto' (the
//            'auto' steps may pick it too: BACKSTAGE_AUTO) · null
import os from 'node:os';
import path from 'node:path';
import { resolveBin, runBin, openTerminal } from './bin.js';
import { runAcpTurn, AcpPeer, CAPS as ACP_CAPS } from './acp.js';
import { ACP_AGENTS } from './acp-list.js';

// Antigravity (any line with `backstage`) in the backstage model's 'auto' steps (server/backstage.js autoOrder).
// false: only when the person chooses it in GUILD → SETTINGS (or SETUP step 2), so a BOSS line, a prohibition
// suggestion or a skill suggestion never uses their Antigravity plan without being asked. true: 'auto' may pick its
// "-low" models after the earlier steps (our own small models, Claude Code's Haiku, a small Codex model)
export const BACKSTAGE_AUTO = false;

const IS_WIN = process.platform === 'win32';
const short = (s, n) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n);
const expand = (d) => path.normalize(String(d).replace(/%([^%]+)%/g, (m, k) => process.env[k] || (k === 'LOCALAPPDATA' ? path.join(os.homedir(), 'AppData', 'Local') : m)));
const looksLikeAuth = (err) => err && (err.code === -32000 || /auth|login|sign.?in|credential/i.test(String(err.message || '')));

// "<id><tab or 2+ spaces><label>" lines (agy models 1.5.23: "gemini-4-hydrogen-high\tGemini 4 Hydrogen (High)", after a
// "Fetching available models..." line; opencode models): the first word is the id. A header line ("Available
// models:") and a word that is no model id are skipped; a mark before the id (* > •) is dropped
export function modelLines(text) {
  const out = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = /^\s*[*>•-]?\s*([a-z0-9][\w.:/@-]{1,80})(?:(?:\t+|\s{2,})(.+?))?\s*$/i.exec(line);
    if (!m || /:$/.test(m[1]) || out.some((x) => x.id === m[1])) continue;
    const rest = String(m[2] || '').trim();
    out.push({ id: m[1], label: rest && !/^\(?default\)?$/i.test(rest) ? short(rest, 60) : m[1] });
  }
  return out.slice(0, 200);
}

// Antigravity's `agy usage --json` (read with agy 1.5.23 on 2026-12-04, no model call): the headless envelope with
//   command: { name: 'usage', data: { description, groups: [{ name: 'Gemini Models', description,
//     buckets: [{ id: 'gemini-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 1,
//     reset_time: '2026-12-11T00:48:13Z' }] }] } }
// Every object with a remaining fraction (or a used percent) is a bar: its window (weekly / 5 hours / daily) from
// `window` or its names, the group's name as its scope (the bucket's own name when it has no group)
export function shapeQuota(j) {
  const bars = [];
  const num = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
  const walk = (o, name, depth, group = '') => {
    if (!o || typeof o !== 'object' || depth > 8 || bars.length >= 12) return;
    if (Array.isArray(o)) {
      for (const x of o) walk(x, name, depth + 1, group);
      return;
    }
    // a group of buckets ("Gemini Models"): its name is the scope of the bars inside
    const inner = Array.isArray(o.buckets) && o.name ? short(o.name, 40) : group;
    const frac = num(o.remaining_fraction ?? o.remainingFraction);
    const used = num(o.used_percent ?? o.usedPercent ?? o.percent_used ?? o.percentUsed);
    if (frac != null || used != null) {
      const label = group || short(o.label || o.name || o.display_name || o.displayName || o.model_group || o.modelGroup || o.group || o.bucket || name, 40);
      const words = `${label} ${o.window || ''} ${o.period || ''} ${o.id || ''} ${o.name || ''} ${name}`.toLowerCase();
      const minutes = /week/.test(words) ? 10080 : /5.?h|five.?hour|hour/.test(words) ? 300 : /day|daily/.test(words) ? 1440 : null;
      const reset = Date.parse(o.reset_time || o.resetTime || o.resets_at || o.resetsAt || '');
      const inSec = num(o.reset_in_seconds ?? o.resetInSeconds);
      const pct = used != null ? used : (1 - Math.max(0, Math.min(1, frac))) * 100;
      bars.push({ minutes, scope: label && !/^(quota|quotas|usage|buckets?)$/i.test(label) ? label : '', usedPercent: Math.round(pct * 100) / 100, resetsAt: Number.isFinite(reset) ? reset : inSec != null ? Date.now() + inSec * 1000 : null });
      return;
    }
    for (const [k, v] of Object.entries(o)) walk(v, k, depth + 1, inner);
  };
  walk(j, '', 0);
  return bars;
}

function parseRawObj(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw;
  if (typeof raw === 'string' && raw.trim().startsWith('{')) {
    try {
      const p = JSON.parse(raw);
      return p && typeof p === 'object' && !Array.isArray(p) ? p : {};
    } catch {
      return {};
    }
  }
  return {};
}

function matchServerId(rawServer, ids) {
  const s = String(rawServer || '').trim();
  if (!s) return null;
  if (Array.isArray(ids) && ids.length) {
    const exact = ids.find((x) => x === s);
    if (exact) return exact;
    const norm = s.toLowerCase();
    const mapped = ids.find((x) => x.toLowerCase() === norm || x.replace(/-/g, '_').toLowerCase() === norm);
    if (mapped) return mapped;
  }
  return s;
}

// an MCP call's server and tool, as the ACP agents name them:
// - Antigravity lazy-loaded `call_mcp_tool`: rawInput `{ ServerName, ToolName, Arguments }` (or camelCase / snake_case
//   variants, or `_meta.mcp`), often titled `"MCP Tool <tool>"` or `"Run call_mcp_tool"`
// - Grok-style "<server>__<tool>" in rawInput.tool_name or the title, "mcp_<server>_<tool>" / "mcp:<server>:<tool>",
//   "<server>/<tool>". Antigravity 1.5.23 eager tools title it "Run mcp_<server>_<tool>" (checked 2026-12-04).
// ids: the servers given in session/new; with them a server whose id has a "-" is found also when the name writes it "_"
// (an id never has "_": server/equipments/index.js ID).
export function mcpTool(u, ids = null) {
  const raw = parseRawObj(u && u.rawInput);
  // A regular shell command carries top-level command / CommandLine: never treat it as an MCP wrapper call.
  const hasShellCmd = typeof raw.command === 'string' || typeof raw.CommandLine === 'string';
  const titleStr = String((u && u.title) || '').trim();
  const titleLooksMcp = /^(?:run\s+)?(?:call_mcp_tool|mcp\s+tool\b)/i.test(titleStr);
  const rawNameIsWrapper = /^(?:run\s+)?call_mcp_tool$/i.test(String(raw.tool_name || raw.name || '').trim());
  const nested = raw.tool_input && typeof raw.tool_input === 'object' && !Array.isArray(raw.tool_input) ? raw.tool_input : null;
  const nestedWrapperArgs = titleLooksMcp || rawNameIsWrapper ? parseRawObj(raw.arguments ?? raw.Arguments) : null;
  const metaMcp = u && u._meta && typeof u._meta === 'object' && u._meta.mcp && typeof u._meta.mcp === 'object' ? u._meta.mcp : null;

  if (!hasShellCmd) {
    for (const [src, allowShortKeys] of [
      [raw, titleLooksMcp],
      [nested, titleLooksMcp],
      [nestedWrapperArgs, titleLooksMcp || rawNameIsWrapper],
      [metaMcp, true],
    ]) {
      if (!src) continue;
      const srvRaw = src.ServerName ?? src.serverName ?? src.server_name ?? (allowShortKeys ? src.server : null);
      const srv = matchServerId(srvRaw, ids);
      if (!srv) continue;
      let tool = src.ToolName ?? src.toolName ?? src.tool_name ?? (allowShortKeys ? src.tool : null);
      if (!tool && titleStr) {
        const tm = /^(?:run\s+)?mcp\s+tool\s+([\w.-]+)$/i.exec(titleStr);
        if (tm) tool = tm[1];
      }
      const toolStr = String(tool || '').trim();
      if (toolStr) return { server: srv, tool: toolStr };
    }
  }

  for (const name of [raw.tool_name, raw.toolName, raw.ToolName, raw.name, titleStr].map((x) => String(x || '').trim().replace(/^run\s+/i, '')).filter(Boolean)) {
    const flat = /^mcp_(.+)$/i.exec(name);
    if (flat && Array.isArray(ids)) {
      const id = ids.find((x) => flat[1].startsWith(`${x}_`) || flat[1].startsWith(`${x.replace(/-/g, '_')}_`));
      if (id) return { server: id, tool: flat[1].slice(id.length + 1) };
    }
    const m = /^([a-z0-9][\w-]*)__([\w.-]+)$/i.exec(name) || /^mcp[_:]([a-z0-9-]+)[_:]([\w.-]+)$/i.exec(name) || /^([a-z0-9][\w-]*)\/([\w.-]+)$/i.exec(name);
    if (m) return { server: m[1], tool: m[2] };
  }
  return null;
}

export function acpHarness(def) {
  const bin = () => resolveBin(def.bin, def.binEnv, { names: def.bins || [], keep: def.keep || null, dirs: (def.dirs || []).map(expand) });
  // the login opens its own command (Mistral Vibe signs in with `vibe`, its ACP server is `vibe-acp`)
  const loginBin = () => (def.login && def.login.bin ? resolveBin(def.login.bin, def.binEnv, { keep: def.keep || null, dirs: (def.dirs || []).map(expand) }) : bin());
  const ID = def.id;
  const LABEL = def.label;
  const helper = def.helper !== false;
  const works = new Set(def.works || []);
  const missing = [...(def.usage ? [] : ['usage']), ...(works.has('steer') ? [] : ['steer']), works.has('compact') ? 'crunchAuto' : 'crunch', ...(works.has('equip') ? [] : ['equip'])];
  const backstage = def.backstage && def.backstage.small instanceof RegExp ? { small: def.backstage.small, chosen: true, auto: BACKSTAGE_AUTO } : null;

  // installed? which version? signed in? (over ACP: initialize, then session/list)
  async function status() {
    const b = bin();
    if (!b) return { installed: false };
    let version = '';
    if (def.version !== null) {
      const v = await runBin(b, def.version || ['--version'], { timeout: 20000, env: def.env || null });
      version = (`${v.stdout} ${v.stderr}`.match(/\d+\.\d+\.\d+/) || [''])[0];
    }
    const peer = new AcpPeer(b, def.args, { cwd: os.tmpdir(), label: LABEL, env: def.env || null });
    const exited = peer.exited.then((code) => Promise.reject(new Error(`${LABEL} exited (${code}) ${peer.tail()}`.trim())));
    exited.catch(() => {});
    try {
      const init = await Promise.race([peer.initialize(), exited]);
      let signedIn = true; // nothing to sign in to, or it cannot say (the turn tells then)
      if ((init.authMethods || []).length) {
        try {
          await Promise.race([peer.request('session/list', {}, 20000), exited]);
        } catch (err) {
          if (looksLikeAuth(err)) signedIn = false;
        }
      }
      // (no account words: ACP does not say how it is signed in)
      return { installed: true, version, path: b.path, loggedIn: signedIn, account: null, error: null };
    } catch (err) {
      return { installed: true, version, path: b.path, loggedIn: false, account: null, error: short(err.message || err, 300) };
    } finally {
      peer.close();
    }
  }

  async function listModels() {
    const own = { id: 'default', label: `${LABEL} (default)`, description: '', efforts: null, vision: true, isDefault: true };
    const b = def.models ? bin() : null;
    if (!b) return [own];
    const r = await runBin(b, def.models, { timeout: 30000, env: def.env || null });
    if (r.code !== 0) return [own];
    return [own, ...modelLines(r.stdout).filter((m) => m.id !== 'default').map((m) => ({ id: m.id, label: m.label, description: '', efforts: null, vision: true, isDefault: false }))];
  }

  const LOGIN_METHODS = [{ id: 'terminal', args: (def.login && def.login.args) || [] }];
  function login() {
    const b = loginBin();
    if (!b) return false;
    return openTerminal(b, LOGIN_METHODS[0].args, `${LABEL} sign-in`);
  }
  async function logout() {
    return { ok: false, output: `${LABEL}: sign out inside ${def.bin}` };
  }

  // MCP servers go in session/new (mcp: true): GameMaster's tools (server/gm/host.js gmKit), and the session's
  // equipment when CAPS.equip (sessions.js equipWorksFor). steer / compact: see runAcpTurn (acp.js)
  function runTurn(opts) {
    const env = def.env || opts.env ? { ...(def.env || {}), ...(opts.env || {}) } : null;
    return runAcpTurn({ id: ID, label: LABEL, bin, args: () => def.args, authPrefer: () => [], mcp: true, mcpTool, mode: def.mode || null, steer: works.has('steer'), compact: works.has('compact'), localCwd: !!def.localCwd, ask: def.ask || null }, { ...opts, env });
  }

  // the plan's usage, from a command that prints it as JSON (no model call)
  async function usage() {
    const b = bin();
    if (!b) return { state: 'notInstalled' };
    const r = await runBin(b, def.usage, { timeout: 30000, env: def.env || null });
    const src = `${def.bin} ${def.usage.join(' ')}`;
    if (r.code !== 0) return { state: 'error', error: short(r.stderr || r.stdout || `exit ${r.code}`, 300), source: src };
    let j = null;
    try {
      j = JSON.parse(r.stdout);
    } catch {
      return { state: 'error', error: 'the output is not JSON', source: src };
    }
    const bars = shapeQuota(j);
    return bars.length ? { state: 'ok', source: src, plan: '', bars, lines: [] } : { state: 'error', error: 'no quota in the output', source: src };
  }

  return {
    ID,
    LABEL,
    INSTALL_HINT: IS_WIN ? def.install.win : def.install.other,
    LOGIN_METHODS,
    TRIAL: def.trial !== false,
    CHECKED: def.checked || null,
    MISSING: missing,
    HELPER: helper,
    BACKSTAGE: backstage ? (backstage.auto ? 'auto' : 'chosen') : null,
    // ask: how its own question tool becomes a choice card ('elicitation': elicitation/create, harness/acp.js)
    CAPS: { ...ACP_CAPS, helper, steer: works.has('steer'), equip: works.has('equip'), ...(def.ask ? { ask: def.ask } : {}), ...(backstage ? { backstage } : {}) },
    status,
    login,
    logout,
    listModels,
    runTurn,
    ...(def.usage ? { usage } : {}),
  };
}

export const ACP_HARNESSES = ACP_AGENTS.map(acpHarness);
export const acpHarnessOf = (id) => ACP_HARNESSES.find((h) => h.ID === id) || null;
