import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';

// Stop a command and everything it started (Issue #1). A shell command runs under cmd.exe / sh, and
// killing only that leaves its children running (a dev server, npm test's workers). Windows: taskkill /T
// (the whole tree). Elsewhere the command leads its own process group, and the group is signalled.
function killTree(child) {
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

// tools that change the machine; each call waits for the user's decision
const MUTATING = new Set(['write_file', 'edit_file', 'run_command']);
export const needsApproval = (name) => MUTATING.has(name);

// commands that get the "hold to parry" treatment and never an "always allow"
const DANGER = /\brm\s+-[a-z]*[rf]|\bdel\s+\/[sq]|\brmdir\b|\brd\s+\/s|\bformat\b|\bmkfs|git\s+push\b.*(--force|\s-f\b)|git\s+reset\s+--hard|git\s+clean\s+-[a-z]*f|curl[^|]*\|\s*(sh|bash)|\bshutdown\b|\breboot\b|Remove-Item\b.*-Recurse|\bdd\s+if=|>\s*\/dev\/sd|\bchmod\s+-R\s+777/i;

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
  if (escapes(root, await realOf(abs))) throw new Error(`path leads outside the workspace through a link: ${rel}`);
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
  let re;
  try {
    re = new RegExp(String(args.pattern || ''), 'i');
  } catch (err) {
    throw new Error(`bad regex: ${err.message}`);
  }
  const root = await resolveInside(workspace, args.path);
  const max = Math.max(1, Math.min(200, Number(args.max_results) || 50));
  const hits = [];
  let scanned = 0;
  async function walk(dir) {
    if (hits.length >= max || scanned > 3000) return;
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (hits.length >= max || scanned > 3000) return;
      const abs = path.join(dir, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) await walk(abs);
        continue;
      }
      scanned++;
      let text;
      try {
        const st = await fs.stat(abs);
        if (st.size > 1024 * 1024) continue;
        text = await fs.readFile(abs, 'utf8');
      } catch {
        continue;
      }
      if (text.includes('\u0000')) continue;
      const lines = text.split(/\r?\n/);
      for (let i = 0; i < lines.length && hits.length < max; i++) {
        if (re.test(lines[i])) hits.push(`${path.relative(workspace, abs)}:${i + 1}: ${lines[i].trim().slice(0, 200)}`);
      }
    }
  }
  await walk(root);
  return { output: hits.join('\n') || '(no matches)', summary: `${hits.length} hits · ${scanned} files` };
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
