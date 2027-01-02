// Finding and starting the external harness CLIs (Claude Code, Codex).
//   - CRUNCH_CLAUDE_BIN / CRUNCH_CODEX_BIN override the lookup (a .js/.mjs/.cjs file runs with node:
//     the tests use small fake CLIs that speak the same protocol)
//   - on Windows an npm "shim" (codex.cmd) is resolved to its node script, so nothing ever goes
//     through a shell and no argument needs shell quoting
//   - login runs the harness's own login command in a new terminal window, where the CLI can
//     show its prompts and open the browser itself
//   - the CLIs start without our other secrets (API keys, GITHUB_TOKEN…): only their own
//     login variables are kept, so the commands they run can't read the rest

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile, execFileSync } from 'node:child_process';
import { safeEnv } from '../tools.js';
import { envOf } from '../env.js';
import { guardChildStreams } from '../child-stdio.js';

const IS_WIN = process.platform === 'win32';
const WIN_EXTS = ['.exe', '.cmd', '.bat', '.ps1', ''];

// Windows: this server keeps the PATH it started with, so a CLI installed since (the Codex
// installer adds its folder to the user PATH) would stay invisible until a restart. Read the
// current user + machine PATH from the registry instead (cached for a few seconds).
let regCache = { at: 0, dirs: [] };
function registryPathDirs() {
  if (!IS_WIN) return [];
  if (Date.now() - regCache.at < 5000) return regCache.dirs;
  const read = (key) => {
    try {
      const out = execFileSync('reg', ['query', key, '/v', 'Path'], { windowsHide: true, encoding: 'utf8', timeout: 4000, stdio: ['ignore', 'pipe', 'ignore'] });
      const m = out.match(/\bPath\s+REG_(?:EXPAND_)?SZ\s+(.*)/i);
      return m ? m[1].trim() : '';
    } catch {
      return '';
    }
  };
  const expand = (s) => s.replace(/%([^%]+)%/g, (m, k) => process.env[k] || m);
  const raw = [read('HKCU\\Environment'), read('HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment')].join(';');
  regCache = { at: Date.now(), dirs: raw.split(';').map((d) => expand(d.trim())).filter(Boolean) };
  return regCache.dirs;
}

// where the official installers put the CLIs, checked after PATH (extra: more folders a CLI's installer uses, from
// the ACP agent list: server/harness/acp-list.js)
function knownDirs(name, extra = []) {
  const home = os.homedir();
  const local = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  const dirs = [...extra, path.join(home, '.local', 'bin')];
  if (IS_WIN) {
    if (name === 'codex') dirs.push(path.join(local, 'Programs', 'OpenAI', 'Codex', 'bin'));
    dirs.push(path.join(local, 'Microsoft', 'WinGet', 'Links'), path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'npm'));
  } else {
    dirs.push('/opt/homebrew/bin', '/usr/local/bin', path.join(home, '.npm-global', 'bin'));
  }
  return dirs;
}

export function onPath(name, extraDirs = []) {
  const seen = new Set();
  const dirs = [...String(process.env.PATH || process.env.Path || '').split(path.delimiter), ...registryPathDirs(), ...knownDirs(name, extraDirs)].filter((d) => {
    const key = IS_WIN ? String(d).toLowerCase() : d;
    if (!d || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  for (const d of dirs) {
    for (const ext of IS_WIN ? WIN_EXTS : ['']) {
      const p = path.join(d, name + ext);
      try {
        if (fs.statSync(p).isFile()) return p;
      } catch {
        /* not here */
      }
    }
  }
  return null;
}

// an npm shim (name.cmd) → the package's node entry, found next to the shim
export function unshim(cmdPath) {
  const dir = path.dirname(cmdPath);
  let text = '';
  try {
    text = fs.readFileSync(cmdPath, 'utf8');
  } catch {
    return null;
  }
  // npm shims end with: "%_prog%"  "%dp0%\node_modules\@openai\codex\bin\codex.js" %*
  const m = text.match(/%dp0%\\(node_modules\\[^"\r\n]+?\.(?:js|mjs|cjs))/i) || text.match(/\$basedir\/(node_modules\/[^"\r\n]+?\.(?:js|mjs|cjs))/);
  if (!m) return null;
  const script = path.join(dir, m[1].replace(/[\\/]/g, path.sep));
  return fs.existsSync(script) ? script : null;
}

// the login variables each CLI may need (everything else secret-looking is left out)
const OWN_ENV = { claude: /^(ANTHROPIC|CLAUDE)_/i, codex: /^(OPENAI|CODEX)_/i, grok: /^(XAI|GROK)_/i, gemini: /^(GEMINI|GOOGLE)_/i };

// → { command, prefix: [], path, keep } ready for spawn(command, [...prefix, ...args]), or null
// envName: the variable without its prefix, e.g. 'CLAUDE_BIN' (CRUNCH_CLAUDE_BIN)
// opts (the ACP agent list, server/harness/acp-list.js): names, more command names to look for after `name`; keep,
// the login variables this CLI keeps (instead of OWN_ENV); dirs, more folders its installer uses
export function resolveBin(name, envName, opts = {}) {
  const override = envOf(envName);
  let candidate = override ? path.resolve(override) : null;
  if (!override) for (const n of [name, ...(opts.names || [])]) if (!candidate) candidate = onPath(n, opts.dirs || []);
  if (!candidate || !fs.existsSync(candidate)) return null;
  const keep = opts.keep || OWN_ENV[name] || null;
  if (/\.(m|c)?js$/i.test(candidate)) return { command: process.execPath, prefix: [candidate], path: candidate, keep };
  if (IS_WIN && /\.(cmd|bat)$/i.test(candidate)) {
    const script = unshim(candidate);
    if (script) return { command: process.execPath, prefix: [script], path: candidate, keep };
    return null; // a batch file we can't unwrap would need a shell; refuse rather than quote args
  }
  if (IS_WIN && /\.ps1$/i.test(candidate)) return null;
  return { command: candidate, prefix: [], path: candidate, keep };
}

export function canWriteStdin(s) {
  return Boolean(s && s.writable && !s.writableEnded && !s.destroyed);
}

export function spawnBin(bin, args, opts = {}) {
  const child = spawn(bin.command, [...bin.prefix, ...args], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: safeEnv(bin.keep), ...opts });
  guardChildStreams(child);
  return child;
}

// run to completion → { code, stdout, stderr } (never rejects)
export function runBin(bin, args, { cwd, timeout = 20000, input, env } = {}) {
  return new Promise((resolve) => {
    const child = execFile(bin.command, [...bin.prefix, ...args], { cwd, timeout, windowsHide: true, maxBuffer: 4 * 1024 * 1024, env: env ? { ...safeEnv(bin.keep), ...env } : safeEnv(bin.keep) }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout || ''), stderr: String(stderr || '') + (err && !stderr ? err.message : '') });
    });
    guardChildStreams(child);
    if (input != null && canWriteStdin(child.stdin)) child.stdin.end(input);
  });
}

// newline-delimited JSON on a stream → onMessage(obj) per line
export function readJsonLines(stream, onMessage, onBadLine, onError) {
  let buf = '';
  stream.on('error', (err) => {
    if (onError) onError(err);
  });
  stream.setEncoding('utf8');
  stream.on('data', (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      let obj;
      try {
        obj = JSON.parse(line);
      } catch {
        if (onBadLine) onBadLine(line);
        continue;
      }
      onMessage(obj);
    }
  });
}

// Opens a terminal window that runs the harness's login command. The command is one of a few
// fixed argument lists (never user text), so it is safe to hand to the OS terminal.
export function openTerminal(bin, args, title) {
  const full = [bin.command, ...bin.prefix, ...args];
  const quoted = full.map((a) => (/[\s"&|<>^]/.test(a) ? `"${a.replace(/"/g, '""')}"` : a)).join(' ');
  if (IS_WIN) {
    // start "<title>" cmd /k <command>: a new console that stays open to show the result
    spawn('cmd.exe', ['/d', '/c', 'start', `"${title}"`, 'cmd.exe', '/k', quoted], { detached: true, stdio: 'ignore', windowsHide: false, windowsVerbatimArguments: true }).unref();
    return true;
  }
  if (process.platform === 'darwin') {
    const script = `tell application "Terminal" to do script ${JSON.stringify(full.map((a) => `'${a.replace(/'/g, "'\\''")}'`).join(' '))}`;
    spawn('osascript', ['-e', script, '-e', 'tell application "Terminal" to activate'], { detached: true, stdio: 'ignore' }).unref();
    return true;
  }
  for (const term of ['x-terminal-emulator', 'gnome-terminal', 'konsole', 'xterm']) {
    if (onPath(term)) {
      const a = term === 'gnome-terminal' ? ['--', ...full] : ['-e', ...full];
      spawn(term, a, { detached: true, stdio: 'ignore' }).unref();
      return true;
    }
  }
  return false;
}
