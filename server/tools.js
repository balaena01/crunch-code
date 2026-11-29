import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { Worker } from 'node:worker_threads';
import { DATA_DIR } from './settings.js';

// The app's own data folder (settings with saved API keys, sessions, push keys) is never the AI's to read
// or write (Issue #6), even when the work folder contains it (a work folder set to the home folder).
// A command that names it is high risk and always asks, whatever the permission mode (approvals.js).
// The one exception: <data folder>/worktrees, where RAID workers do their tasks (each in its own folder,
// and the usual workspace check keeps a worker inside its own).
export const OFF_LIMITS = [DATA_DIR]; // (exported so the tests can add stand-in folders)
export const OFF_LIMITS_EXCEPT = [path.join(DATA_DIR, 'worktrees')];
// the folder's names, also as globs (.crunch*, .adhd-h*)
const DATA_DIR_WORDS = /\.crunch|\.adhd-h/i;
const norm = (p) => String(p).toLowerCase().replace(/\\/g, '/');
export function touchesDataDir(text) {
  let low = norm(text || '');
  // a worker naming its own worktree is fine; climbing out of it (worktrees/..) is not
  for (const w of OFF_LIMITS_EXCEPT) low = low.split(norm(w)).join('<worktrees>');
  low = low.replace(/[~$%\w:./-]*?\.(crunch-code|adhd-herness)\/worktrees/g, '<worktrees>');
  if (/<worktrees>\/?\.\./.test(low)) return true;
  if (DATA_DIR_WORDS.test(low)) return true;
  return OFF_LIMITS.some((d) => low.includes(norm(d)));
}
// is p (an absolute path) in the data folder, outside its worktrees?
function offLimits(p) {
  const within = (dir) => {
    const rel = path.relative(dir, p);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  };
  return OFF_LIMITS.some(within) && !OFF_LIMITS_EXCEPT.some(within);
}

// Stop a command and everything it started (Issue #1). A shell command runs under cmd.exe / sh, and
// killing only that leaves its children running (a dev server, npm test's workers). Windows: taskkill /T
// (the whole tree). Elsewhere the command leads its own process group, and the group is signalled.
export function killTree(child) {
  if (!child.pid || child.exitCode !== null) return;
  if (process.platform === 'win32') {
    execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {});
    return;
  }
  try {
    process.kill(-child.pid, 'SIGTERM');
  } catch {
    child.kill('SIGTERM');
  }
  setTimeout(() => {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      // the group is gone already
    }
  }, 2000).unref();
}

// Workspace tools. Everything is confined to the workspace root.
// Read-only tools run freely; write_file / edit_file / run_command need the user's approval
// (see approvals.js and the BOSS ENCOUNTER in the client).
export const TOOL_DEFS = [
  {
    type: 'function',
    function: {
      name: 'list_dir',
      description: 'List the entries of a directory inside the workspace.',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string', description: 'Workspace-relative path. Defaults to ".".' } },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Read a UTF-8 text file inside the workspace. Returns numbered lines.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Workspace-relative file path.' },
          offset: { type: 'integer', description: '1-based first line. Defaults to 1.' },
          limit: { type: 'integer', description: 'Maximum lines to return. Defaults to 400.' },
        },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'grep',
      description: 'Search workspace files with a JavaScript regular expression. Returns path:line: text matches.',
      parameters: {
        type: 'object',
        properties: {
          pattern: { type: 'string', description: 'Regular expression.' },
          path: { type: 'string', description: 'Workspace-relative directory to search. Defaults to ".".' },
          max_results: { type: 'integer', description: 'Defaults to 50.' },
        },
        required: ['pattern'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_file',
      description: 'Create or overwrite a UTF-8 text file inside the workspace. Requires user approval.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Workspace-relative file path.' },
          content: { type: 'string', description: 'Full file content.' },
        },
        required: ['path', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'edit_file',
      description: 'Replace one exact, unique occurrence of old_string with new_string in a workspace file. Requires user approval.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Workspace-relative file path.' },
          old_string: { type: 'string', description: 'Exact text to replace; must occur exactly once.' },
          new_string: { type: 'string', description: 'Replacement text.' },
        },
        required: ['path', 'old_string', 'new_string'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'run_command',
      description: 'Run a shell command in the workspace root and return its combined output and exit code. Requires user approval.',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', description: 'The command line to run.' },
          timeout_ms: { type: 'integer', description: 'Defaults to 60000, max 300000.' },
        },
        required: ['command'],
      },
    },
  },
];

// The two tools behind the equipment a session wears (server/equipments/): only sent when something is
// equipped. The equipped tools themselves stay out of the tool list (they are many, and they would make
// every request heavier): the AI reads a short listing, asks for a tool's parameters, then runs it.
export const EQUIP_TOOL_DEFS = [
  {
    type: 'function',
    function: {
      name: 'equipment_tools',
      description: 'Show the tools of your equipment with their parameters. Give an equipment id, a word to search for, or both.',
      parameters: {
        type: 'object',
        properties: {
          equipment: { type: 'string', description: 'Equipment id from the equipped list (optional).' },
          query: { type: 'string', description: 'A word in the tool name or description (optional).' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'use_equipment',
      description: 'Run one equipment tool. The user approves it first.',
      parameters: {
        type: 'object',
        properties: {
          tool: { type: 'string', description: 'The tool as "<equipment>/<tool>", e.g. "github/create_issue".' },
          arguments: { type: 'object', description: 'The tool arguments, following the parameters equipment_tools showed.' },
        },
        required: ['tool'],
      },
    },
  },
];

// tools that change the machine; each call waits for the user's decision
const MUTATING = new Set(['write_file', 'edit_file', 'run_command', 'use_equipment']);
export const needsApproval = (name) => MUTATING.has(name);

// commands that get the "hold to parry" treatment and never an "always allow"
// High-risk commands (they ask every time and never ride on "always"). A list, so it errs on the side of
// asking: deleting trees in sh / cmd / PowerShell (and their short aliases), wiping disks and partitions,
// throwing away git history or uncommitted work, running code fetched from the net, stopping the machine.
const DANGER = new RegExp(
  [
    String.raw`\brm\s+-[a-z]*[rf]`, // rm -rf, rm -r, rm -f
    String.raw`\b(del|erase)\b[^\n|&;]*\s\/[sqf]\b`, // del /s /q … (the switches may come last)
    String.raw`\b(rd|rmdir)\b`, // rd /s, rmdir (any form)
    String.raw`\b(ri|rm|rmdir|del|erase|rd|remove-item)\b[^\n|&;]*\s-(r|re|rec|recu|recur|recurs|recurse|fo|for|forc|force)\b`, // PowerShell aliases, -r / -fo prefixes
    String.raw`(^|[;&|(]\s*)format(\.com)?\s+`, // format as a command (format D:), not the word in npm run format:check
    String.raw`\b(format-volume|clear-disk|remove-partition|initialize-disk|diskpart|mkfs\S*)\b`,
    String.raw`\bdd\s+if=`,
    String.raw`>\s*\/dev\/(sd|nvme|disk)`,
    String.raw`\b(cipher\s+\/w|vssadmin\b.*\bdelete|wbadmin\b.*\bdelete|reg\s+delete|bcdedit|takeown)\b`,
    String.raw`\b(shutdown|reboot|halt|poweroff|stop-computer|restart-computer)\b`,
    String.raw`\bgit\s+push\b[^\n]*(--force|--mirror|--delete|\s-f\b|\s\+\S)`, // force, mirror, delete, +refspec
    String.raw`\bgit\s+reset\s+--hard`,
    String.raw`\bgit\s+clean\s+-[a-z]*f`,
    String.raw`\bgit\s+(checkout|restore)\s+(--\s+)?\.(\s|$)`, // throw away every uncommitted change
    String.raw`\bgit\s+(branch\s+-D|stash\s+(drop|clear)|filter-branch|update-ref\s+-d)\b`,
    String.raw`\b(curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod)\b[^\n]*\|\s*(sh|bash|zsh|iex|invoke-expression|python3?|node|pwsh|powershell)\b`,
    String.raw`\b(iex|invoke-expression)\b`,
    String.raw`\bfind\b[^\n]*\s-delete\b`,
    String.raw`\bxargs\b[^\n]*\brm\b`,
    String.raw`\bchmod\s+-R\s+777`,
    String.raw`:\(\)\s*\{[^}]*\};\s*:`, // fork bomb
  ].join('|'),
  'i',
);

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.next', '.venv', '__pycache__']);
const MAX_OUTPUT = 24000;

const escapes = (root, abs) => {
  const r = path.relative(root, abs);
  return r === '..' || r.startsWith(`..${path.sep}`) || path.isAbsolute(r);
};

// the real location of a path: links followed. A path that doesn't exist yet (a new file) is
// checked through its nearest existing parent folder.
async function realOf(abs) {
  let cur = abs;
  const rest = [];
  for (;;) {
    try {
      return path.join(await fs.realpath(cur), ...rest);
    } catch (err) {
      if (err.code !== 'ENOENT' && err.code !== 'ENOTDIR') throw err;
      const up = path.dirname(cur);
      if (up === cur) return abs;
      rest.unshift(path.basename(cur));
      cur = up;
    }
  }
}

// A workspace path → its absolute path, or an error when it leaves the workspace. Checked twice:
// by the text of the path, then by where it really lands, so a symlink or junction inside the
// folder can't lead outside it.
export async function resolveInside(workspace, rel = '.') {
  const abs = path.resolve(workspace, String(rel || '.'));
  if (escapes(workspace, abs)) throw new Error(`path escapes workspace: ${rel}`);
  const root = await realOf(path.resolve(workspace));
  const real = await realOf(abs);
  if (escapes(root, real)) throw new Error(`path leads outside the workspace through a link: ${rel}`);
  if (offLimits(abs) || offLimits(real)) throw new Error(`the app's own data folder (settings, keys) is off limits: ${rel}`);
  return abs;
}

// The environment for commands the AI runs: without API keys, tokens, passwords or other
// secrets, so a command can't print them (`set`, `env`, `echo %OPENAI_API_KEY%`).
// keep: names to leave in anyway (a harness CLI needs its own login variables).
const SECRET_NAME = /API[_-]?KEY|SECRET|TOKEN|PASSWORD|PASSWD|CREDENTIAL|PRIVATE[_-]?KEY/i;
export function safeEnv(keep = null) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (SECRET_NAME.test(k) && !(keep && keep.test(k))) continue;
    env[k] = v;
  }
  return env;
}

function clip(text) {
  return text.length > MAX_OUTPUT ? `${text.slice(0, MAX_OUTPUT)}\n… (truncated ${text.length - MAX_OUTPUT} chars)` : text;
}

async function listDir(workspace, args) {
  const abs = await resolveInside(workspace, args.path);
  const entries = await fs.readdir(abs, { withFileTypes: true });
  entries.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
  const lines = entries.map((e) => (e.isDirectory() ? `${e.name}/` : e.name));
  return { output: lines.join('\n') || '(empty)', summary: `${entries.length} entries` };
}

async function readFile(workspace, args) {
  const abs = await resolveInside(workspace, args.path);
  const st = await fs.stat(abs);
  if (st.size > 2 * 1024 * 1024) throw new Error(`file too large (${st.size} bytes)`);
  const text = await fs.readFile(abs, 'utf8');
  if (text.includes('\u0000')) throw new Error('binary file');
  const all = text.split(/\r?\n/);
  const offset = Math.max(1, Number(args.offset) || 1);
  const limit = Math.max(1, Math.min(2000, Number(args.limit) || 400));
  const slice = all.slice(offset - 1, offset - 1 + limit);
  const body = slice.map((l, i) => `${String(offset + i).padStart(5)}  ${l}`).join('\n');
  return { output: clip(body), summary: `${slice.length}/${all.length} lines · ${st.size} B` };
}

async function grep(workspace, args) {
  const pattern = String(args.pattern || '');
  if (pattern.length > 500) throw new Error('pattern too long (500 characters at most)');
  try {
    new RegExp(pattern, 'i'); // eslint-disable-line no-new
  } catch (err) {
    throw new Error(`bad regex: ${err.message}`);
  }
  const root = await resolveInside(workspace, args.path);
  const max = Math.max(1, Math.min(200, Number(args.max_results) || 50));
  // the search runs on its own thread with a time limit: a pattern that backtracks forever stops there,
  // not in the server (Issue #10)
  const GREP_MS = Math.max(1, Number(process.env.CRUNCH_GREP_TIMEOUT) || 10) * 1000; // seconds (CRUNCH_GREP_TIMEOUT)
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./grep-worker.js', import.meta.url), { workerData: { pattern, root, workspace, max, skipDirs: [...SKIP_DIRS], offLimits: OFF_LIMITS, except: OFF_LIMITS_EXCEPT } });
    const timer = setTimeout(() => {
      worker.terminate();
      reject(new Error(`the search took longer than ${GREP_MS / 1000} s and was stopped (a simpler pattern, or a narrower path, will do)`));
    }, GREP_MS);
    worker.once('message', ({ hits, scanned }) => {
      clearTimeout(timer);
      worker.terminate();
      resolve({ output: hits.join('\n') || '(no matches)', summary: `${hits.length} hits · ${scanned} files` });
    });
    worker.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

async function writeFile(workspace, args) {
  const abs = await resolveInside(workspace, args.path);
  const content = String(args.content ?? '');
  let existed = false;
  try {
    await fs.stat(abs);
    existed = true;
  } catch {
    existed = false;
  }
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, content, 'utf8');
  const lines = content.split(/\r?\n/).length;
  const verb = existed ? 'overwrote' : 'created';
  return { output: `${verb} ${args.path} (${lines} lines, ${Buffer.byteLength(content)} B)`, summary: `${verb} · ${lines} lines` };
}

async function editFile(workspace, args) {
  const abs = await resolveInside(workspace, args.path);
  const text = await fs.readFile(abs, 'utf8');
  const oldS = String(args.old_string ?? '');
  const newS = String(args.new_string ?? '');
  if (!oldS) throw new Error('old_string is empty');
  const count = text.split(oldS).length - 1;
  if (count === 0) throw new Error('old_string not found in file');
  if (count > 1) throw new Error(`old_string occurs ${count} times; include more context to make it unique`);
  await fs.writeFile(abs, text.replace(oldS, () => newS), 'utf8');
  const minus = oldS.split(/\r?\n/).length;
  const plus = newS.split(/\r?\n/).length;
  return { output: `edited ${args.path}: -${minus} +${plus} lines`, summary: `+${plus} -${minus} lines` };
}

function runCommand(workspace, args, signal) {
  const command = String(args.command || '').trim();
  if (!command) throw new Error('empty command');
  const timeout = Math.max(1000, Math.min(300000, Number(args.timeout_ms) || 60000));
  // UTF-8 console on Windows so Japanese output doesn't turn into mojibake
  const line = process.platform === 'win32' ? `chcp 65001>nul & ${command}` : command;
  return new Promise((resolve) => {
    const child = spawn(line, { cwd: workspace, shell: true, windowsHide: true, env: safeEnv(), detached: process.platform !== 'win32' }); // its own process group, so the whole group can be stopped
    let out = '';
    let killed = '';
    const onData = (d) => {
      if (out.length < 60000) out += d.toString('utf8');
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    const timer = setTimeout(() => {
      killed = `killed after ${timeout} ms`;
      killTree(child);
    }, timeout);
    const onAbort = () => {
      killed = 'aborted';
      killTree(child);
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ ok: false, output: `error: ${err.message}`, summary: err.message.slice(0, 80) });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      const body = clip(`${out || '(no output)'}${killed ? `\n… ${killed}` : ''}`);
      resolve({ ok: code === 0 && !killed, output: `${body}\n[exit ${code}]`, summary: killed || `exit ${code}` });
    });
  });
}

// What the approval dialog shows: target, a readable preview, and a risk level.
export async function describeForApproval(name, rawArgs, workspace) {
  let args = {};
  try {
    args = typeof rawArgs === 'string' ? (rawArgs.trim() ? JSON.parse(rawArgs) : {}) : rawArgs || {};
  } catch {
    return { target: '(invalid arguments)', preview: String(rawArgs).slice(0, 2000), risk: 'medium' };
  }
  const outside = async (rel) => {
    try {
      await resolveInside(workspace, rel);
      return false;
    } catch {
      return true;
    }
  };
  if (name === 'run_command') {
    const cmd = String(args.command || '');
    if (touchesDataDir(cmd)) return { target: cmd, preview: `$ ${cmd}\n(cwd: ${workspace})\n⚠ names the app's own data folder (settings, saved keys): always asked`, risk: 'high', sensitive: true };
    return { target: cmd, preview: `$ ${cmd}\n(cwd: ${workspace})`, risk: DANGER.test(cmd) ? 'high' : 'medium' };
  }
  if (name === 'write_file') {
    if (await outside(args.path)) return { target: String(args.path), preview: 'path escapes the workspace (the tool will refuse)', risk: 'high' };
    let existed = false;
    try {
      await fs.stat(await resolveInside(workspace, args.path));
      existed = true;
    } catch {
      existed = false;
    }
    const lines = String(args.content ?? '').split(/\r?\n/);
    const head = lines.slice(0, 40).map((l) => `+ ${l}`).join('\n');
    return {
      target: String(args.path),
      note: existed ? 'overwrites an existing file' : 'creates a new file',
      preview: `${head}${lines.length > 40 ? `\n… ${lines.length - 40} more lines` : ''}`,
      risk: existed ? 'medium' : 'low',
    };
  }
  if (name === 'edit_file') {
    if (await outside(args.path)) return { target: String(args.path), preview: 'path escapes the workspace (the tool will refuse)', risk: 'high' };
    const minus = String(args.old_string ?? '').split(/\r?\n/).slice(0, 24).map((l) => `- ${l}`);
    const plus = String(args.new_string ?? '').split(/\r?\n/).slice(0, 24).map((l) => `+ ${l}`);
    return { target: String(args.path), preview: [...minus, ...plus].join('\n'), risk: 'low' };
  }
  return { target: '', preview: JSON.stringify(args, null, 2).slice(0, 2000), risk: 'medium' };
}

const IMPL = { list_dir: listDir, read_file: readFile, grep, write_file: writeFile, edit_file: editFile, run_command: runCommand };

export async function executeTool(name, rawArgs, workspace, signal) {
  const impl = IMPL[name];
  if (!impl) return { ok: false, output: `unknown tool: ${name}`, summary: 'unknown tool' };
  let args = {};
  try {
    args = typeof rawArgs === 'string' ? (rawArgs.trim() ? JSON.parse(rawArgs) : {}) : rawArgs || {};
  } catch (err) {
    return { ok: false, output: `invalid JSON arguments: ${err.message}`, summary: 'bad args' };
  }
  try {
    const r = await impl(workspace, args, signal);
    return { ok: true, ...r };
  } catch (err) {
    return { ok: false, output: `error: ${err.message}`, summary: err.message.slice(0, 80) };
  }
}
