// Grok Build (xAI's coding agent CLI) as an external harness, through ACP: `grok agent stdio`
// (server/harness/acp.js). Sign-in is Grok's own: `grok login` (browser or device code), or an
// XAI_API_KEY in the environment. Grok's built-in image generation (image_gen) needs the login
// with a SuperGrok / X Premium+ plan; the pictures it saves under ~/.grok/sessions show in the LOG.
import os from 'node:os';
import path from 'node:path';
import { resolveBin, runBin, openTerminal } from './bin.js';
import { runAcpTurn, probe } from './acp.js';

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

export function runTurn(opts) {
  return runAcpTurn({ label: LABEL, bin, args: () => ARGS, authPrefer }, opts);
}
