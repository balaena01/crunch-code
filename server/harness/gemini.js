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

export function runTurn(opts) {
  return runAcpTurn({ label: LABEL, bin, args, authPrefer }, opts);
}
