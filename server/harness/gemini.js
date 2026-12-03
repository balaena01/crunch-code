// Gemini CLI as an external harness, through ACP: `gemini --experimental-acp` (server/harness/acp.js).
// Sign-in is Gemini CLI's own: a Google account (the first interactive run asks), or a
// GEMINI_API_KEY / GOOGLE_API_KEY in the environment. The status check only looks for those (it
// never starts a sign-in, which could open a browser). Gemini CLI needs Node.js 20 or newer.
// Image generation is not built in: the nanobanana extension adds it (it needs a Gemini API key)
// and saves pictures to ./nanobanana-output/ in the work folder, so they show in the LOG.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveBin, runBin, openTerminal } from './bin.js';
import { runAcpTurn } from './acp.js';

export { CAPS } from './acp.js'; // what it can do for the prohibitions (asks only for some tools, no words back)

export const ID = 'gemini';
export const LABEL = 'Gemini CLI';
const BIN_ENV = 'GEMINI_BIN'; // CRUNCH_GEMINI_BIN
export const INSTALL_HINT = 'npm i -g @google/gemini-cli';

const bin = () => resolveBin('gemini', BIN_ENV);
const hasKey = () => !!(process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || process.env.GOOGLE_GENAI_USE_VERTEXAI);
const authPrefer = () => (hasKey() ? ['gemini-api-key', 'vertex-ai', 'oauth-personal'] : ['oauth-personal']);
const args = ({ model }) => ['--experimental-acp', ...(model && model !== 'default' && model !== 'auto' ? ['-m', model] : [])];

// signed in = cached Google credentials, or an API key in the environment
function signedIn() {
  if (hasKey()) return { method: 'api key' };
  const dir = path.join(os.homedir(), '.gemini');
  if (fs.existsSync(path.join(dir, 'oauth_creds.json'))) return { method: 'google' };
  return null;
}

export async function status() {
  const b = bin();
  if (!b) return { installed: false };
  const v = await runBin(b, ['--version'], { timeout: 30000 });
  const version = (`${v.stdout} ${v.stderr}`.match(/\d+\.\d+\.\d+/) || [''])[0];
  if (!version && v.code !== 0) return { installed: true, version: '', path: b.path, loggedIn: false, account: null, error: `gemini --version failed (Node.js 20+ is needed): ${(v.stderr || v.stdout).trim().slice(0, 200)}` };
  const who = signedIn();
  return { installed: true, version, path: b.path, loggedIn: !!who, account: who ? { method: who.method, plan: '' } : null, error: null };
}

export const LOGIN_METHODS = [{ id: 'google', args: [] }];

// the first interactive run of gemini asks how to sign in
export function login() {
  const b = bin();
  if (!b) return false;
  return openTerminal(b, [], 'Gemini CLI sign-in');
}

export async function logout() {
  return { ok: false, output: 'Gemini CLI: switch or sign out with /auth inside gemini' };
}

// Gemini CLI's model aliases (it maps them to the current models itself)
export async function listModels() {
  return [
    { id: 'auto', label: 'Gemini (auto)', description: '', efforts: null, vision: true, isDefault: true },
    { id: 'pro', label: 'Gemini Pro', description: '', efforts: null, vision: true, isDefault: false },
    { id: 'flash', label: 'Gemini Flash', description: '', efforts: null, vision: true, isDefault: false },
    { id: 'flash-lite', label: 'Gemini Flash-Lite', description: '', efforts: null, vision: true, isDefault: false },
  ];
}

// What Gemini CLI adds to plain ACP (read in the 0.72.0 package: acpSessionManager.ts, acpSession.ts, mcp-tool.ts;
// not with a real turn, Gemini CLI is not on this PC):
//   - mcp: session/new and session/load take MCP servers (stdio, http, sse), merged over the user's own settings.
//     An MCP tool asks first ("Confirm MCP Tool Execution") unless its server is trusted, and only that permission
//     request names the server and the tool: _meta["gemini-cli"].mcp = { server_name, tool_name } (the model sees
//     the tool as "mcp_<server>_<tool>"). So the card of a pending call waits for that request (holdPending).
//   - no plan usage: no ACP extension method, no CLI subcommand (its TUI's /stats reads Google's internal quota API,
//     which we do not call). A prompt refused for a used-up quota (LIMIT_ERROR: Gemini's own words) is told as a
//     reached limit, without a reset time. "Model capacity exhausted" is Google's side being busy, not the quota.
//   - adding words to a running turn: a second session/prompt ends the running one (pendingPrompt.abort()), so
//     CAPS.steer stays false
export const mcpTool = (u) => {
  const g = u && u._meta && u._meta['gemini-cli'] && u._meta['gemini-cli'].mcp;
  return g && g.server_name && g.tool_name ? { server: String(g.server_name), tool: String(g.tool_name) } : null;
};
export const LIMIT_ERROR = /exhausted your daily quota|quota will reset|QUOTA_EXHAUSTED|spending cap|INSUFFICIENT_G1_CREDITS/i;

export function runTurn(opts) {
  return runAcpTurn({ id: ID, label: LABEL, bin, args, authPrefer, mcp: true, mcpTool, holdPending: true, limitError: LIMIT_ERROR }, opts);
}
