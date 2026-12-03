// Grok Build (xAI's coding agent CLI) as an external harness, through ACP: `grok agent stdio`
// (server/harness/acp.js). Sign-in is Grok's own: `grok login` (browser or device code), or an
// XAI_API_KEY in the environment. Grok's built-in image generation (image_gen) needs the login
// with a SuperGrok / X Premium+ plan; the pictures it saves under ~/.grok/sessions show in the LOG.
import os from 'node:os';
import path from 'node:path';
import { resolveBin, runBin, openTerminal } from './bin.js';
import { runAcpTurn, probe, AcpPeer, authenticate } from './acp.js';

export { CAPS } from './acp.js'; // what it can do for the prohibitions (asks only for some tools, no words back)
export const ID = 'grok';
export const LABEL = 'Grok Build';
const BIN_ENV = 'GROK_BIN'; // CRUNCH_GROK_BIN
export const INSTALL_HINT = process.platform === 'win32' ? 'irm https://x.ai/cli/install.ps1 | iex' : 'curl -fsSL https://x.ai/cli/install.sh | bash';
export const IMAGE_DIR = path.join(os.homedir(), '.grok', 'sessions');

const bin = () => resolveBin('grok', BIN_ENV);
const ARGS = ['agent', 'stdio'];
const authPrefer = () => (process.env.XAI_API_KEY ? ['cached_token', 'xai.api_key'] : ['cached_token']);

export async function status() {
  const b = bin();
  if (!b) return { installed: false };
  const v = await runBin(b, ['--version'], { timeout: 20000 });
  const version = (`${v.stdout} ${v.stderr}`.match(/\d+\.\d+\.\d+/) || [''])[0];
  try {
    const { signedIn } = await probe(b, ARGS, { label: LABEL, cwd: os.tmpdir(), authPrefer: authPrefer() });
    return { installed: true, version, path: b.path, loggedIn: !!signedIn, account: signedIn ? { method: process.env.XAI_API_KEY ? 'api key' : 'login', plan: '' } : null, error: null };
  } catch (err) {
    return { installed: true, version, path: b.path, loggedIn: false, account: null, error: String(err.message || err).slice(0, 300) };
  }
}

export const LOGIN_METHODS = [
  { id: 'browser', args: ['login'] },
  { id: 'device', args: ['login', '--device-auth'] },
];

export function login(method = 'browser') {
  const b = bin();
  if (!b) return false;
  const m = LOGIN_METHODS.find((x) => x.id === method) || LOGIN_METHODS[0];
  return openTerminal(b, m.args, 'Grok login');
}

export async function logout() {
  const b = bin();
  if (!b) return { ok: false };
  const r = await runBin(b, ['logout'], { timeout: 20000 });
  return { ok: r.code === 0, output: (r.stdout || r.stderr).trim().slice(0, 300) };
}

// `grok models`: one model per line (the first word); the agent's own default comes first
export async function listModels() {
  const b = bin();
  if (!b) return [];
  const r = await runBin(b, ['models'], { timeout: 30000 });
  const ids = [];
  for (const line of r.stdout.split('\n')) {
    const m = line.trim().match(/^[*>•-]?\s*([a-z0-9][\w.:/-]{1,60})(?:\s|$)/i);
    if (m && /\d|grok/i.test(m[1]) && !ids.includes(m[1])) ids.push(m[1]);
  }
  return [{ id: 'default', label: 'Grok (default)', description: '', efforts: null, vision: true, isDefault: true }, ...ids.map((id) => ({ id, label: id, description: '', efforts: null, vision: true, isDefault: false }))];
}

// A turn (server/harness/acp.js), with what Grok adds to plain ACP:
//   - mcp: the session's equipment goes in session/new as MCP servers; Grok asks before each use of their tools
//     (checked with a real grok 1.0.100 turn)
//   - limits: the plan's usage (_x.ai/billing) read beside the prompt → 'limit' events (90 % or more of a window);
//     a prompt refused for a used-up plan (LIMIT_ERROR: the words Grok's own screens use) counts as reached
// Not possible over `grok agent stdio` (1.0.100): adding words to a running turn. A session/prompt sent while a turn
// runs waits in Grok's own queue and runs as the next turn (checked with a real turn); Grok's steering
// (features.pending_steer, the x.ai/queue/* methods) is on its background-service route only. So CAPS.steer stays
// false and such words wait for the next turn on our side (sessions.js), as before.
const LIMIT_ERROR = /weekly limit|monthly limit|usage limit|credit limit|spending cap|run out of credits|status 402/i;

// the plan's windows → 'limit' events: 90 % used or more is a warning, 100 % reached (as claude.js and codex.js);
// reached: the prompt was refused for a used-up plan, so every window counts as reached
export function limitEventsOf(shaped = {}, { reached = false } = {}) {
  const out = [];
  for (const b of shaped.bars || []) {
    const level = reached || b.usedPercent >= 100 ? 'reached' : b.usedPercent >= 90 ? 'warning' : null;
    if (level) out.push({ type: 'limit', source: ID, label: LABEL, level, minutes: b.minutes, scope: b.scope || '', usedPercent: b.usedPercent, resetsAt: b.resetsAt });
  }
  if (reached && !out.length) out.push({ type: 'limit', source: ID, label: LABEL, level: 'reached', minutes: null, scope: '', usedPercent: null, resetsAt: null });
  return out;
}

const limits = async (peer, opts) => limitEventsOf(shapeGrokBilling(await peer.request('_x.ai/billing', {}, 15000)), opts);
// an MCP call through Grok's use_tool: tool_name "<server>__<tool>" (the title says the same after the first update)
export const mcpTool = (u) => {
  const raw = u && u.rawInput && typeof u.rawInput === 'object' ? u.rawInput : {};
  const m = /^(.+?)__(.+)$/.exec(String(raw.tool_name || (u && u.title) || ''));
  return m ? { server: m[1], tool: m[2] } : null;
};

export function runTurn(opts) {
  return runAcpTurn({ id: ID, label: LABEL, bin, args: () => ARGS, authPrefer, mcp: true, mcpTool, limits, limitError: LIMIT_ERROR }, opts);
}

// ── USAGE (server/usage.js) ────────────────────────────────────────────
// Grok's own ACP extension method `_x.ai/billing` (xai-grok-shell, extensions/billing.rs): the plan's usage that
// `/usage` in Grok's TUI shows. `grok usage` itself only answers on Grok's background-service route; on a plain
// install it says to use /usage in the TUI. Asked after initialize + authenticate with the cached login; no prompt
// is sent, no model runs. The answer (grok.com /billing?format=credits, as the CLI passes it on):
//   { config: { currentPeriod: { type: 'USAGE_PERIOD_TYPE_WEEKLY' | …MONTHLY, start, end }, creditUsagePercent,
//     onDemandCap: {val}, onDemandUsed: {val}, prepaidBalance: {val}, billingPeriodStart, billingPeriodEnd, … },
//     subscription_tier: 'SuperGrok Lite', on_demand_enabled }
// A number that is 0 is left out of the answer (as protobuf JSON does): no creditUsagePercent = 0 % used.
// Money is in `Cent` objects: val is cents. The user's id and anything else in the answer are not passed on.
const cents = (c) => (c && Number.isFinite(Number(c.val)) ? Number(c.val) / 100 : null);

export function shapeGrokBilling(r = {}) {
  const c = (r && r.config) || {};
  const period = c.currentPeriod && typeof c.currentPeriod === 'object' ? c.currentPeriod : null;
  const type = String((period && period.type) || '');
  const bars = [];
  const lines = [];
  if (period) {
    const used = Number.isFinite(Number(c.creditUsagePercent)) ? Math.max(0, Number(c.creditUsagePercent)) : 0;
    const end = Date.parse(period.end || c.billingPeriodEnd || '');
    const monthly = /MONTHLY/.test(type);
    bars.push({ minutes: /WEEKLY/.test(type) ? 10080 : null, ...(monthly ? { label: 'month' } : {}), scope: '', usedPercent: Math.round(used * 100) / 100, resetsAt: Number.isFinite(end) ? end : null });
    if (used >= 100) lines.push({ key: 'reached', value: monthly ? 'monthly' : 'weekly' });
  }
  const cap = cents(c.onDemandCap);
  const spent = cents(c.onDemandUsed) || 0;
  if (cap) lines.push({ key: 'payg', used: Math.round(spent * 100) / 100, cap: Math.round(cap * 100) / 100 });
  const prepaid = cents(c.prepaidBalance);
  if (prepaid) lines.push({ key: 'purchasedUsd', value: Math.round(prepaid * 100) / 100 });
  return { plan: String(r.subscription_tier || '').slice(0, 40), bars, lines };
}

export async function usage() {
  const b = bin();
  if (!b) return { state: 'notInstalled' };
  const peer = new AcpPeer(b, ARGS, { cwd: os.tmpdir(), label: LABEL });
  const exited = peer.exited.then((code) => Promise.reject(new Error(`${LABEL} exited (${code}) ${peer.tail()}`.trim())));
  exited.catch(() => {}); // it also ends after close(): no unhandled rejection then
  try {
    const init = await Promise.race([peer.initialize(), exited]);
    await Promise.race([authenticate(peer, init.authMethods || [], authPrefer()), exited]);
    const r = await Promise.race([peer.request('_x.ai/billing', {}, 30000), exited]);
    return { state: 'ok', source: 'grok agent stdio · _x.ai/billing', ...shapeGrokBilling(r) };
  } catch (err) {
    return { state: 'error', error: String(err.message || err).slice(0, 300) };
  } finally {
    peer.close();
  }
}
