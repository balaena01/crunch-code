// A Swarm agent's commands (stage 1b of docs/internal/swarm-v3.md):
//   fenceOf(command)   what the Swarm refuses before any approval: git that writes (commits, branches, the index,
//                      stash, fetch…: the app runs git), and a command that names another agent's folder, the shared
//                      branch's folder, the user's folder or the repository's git folder
//   allocPorts(n)      a range of 10 free ports per agent (PORT, CRUNCH_SWARM_PORTS)
//   Backgrounds        our own loop's run_command with background: true (a server): its output goes into
//                      bg-<n>.log in the agent's scratch folder; stop_background stops it; at most 3 per agent; every
//                      one is stopped when the Swarm ends
// A command's places are read the way server/prohibit-match.js reads them (parseCommand: each part's program, words,
// redirects, and the folder a cd moved to). A place written with a variable is not seen: commands are not fully
// fenced (docs/kernel.md, what is not guaranteed).
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseCommand } from '../prohibit-match.js';
import { safeEnv, killTree } from '../tools.js';
import { resolveBinary as resolveShBinary } from '../sh/client.js';

const WIN = process.platform === 'win32';
const WINDOWS_BACKGROUND = fileURLToPath(new URL('./background-win.js', import.meta.url));
// git subcommands an agent may run itself: they only read
const GIT_READ = new Set(['status', 'diff', 'log', 'show', 'blame', 'grep', 'ls-files', 'rev-parse', 'cat-file', 'ls-tree', 'rev-list', 'shortlog', 'describe', 'show-ref', 'merge-base', 'help', 'version', 'whatchanged', 'annotate', 'name-rev', 'for-each-ref', 'check-ignore', 'diff-tree', 'diff-files', 'diff-index', 'var']);
// git's own options that take the next word as their value (git -C <dir> status)
const GIT_OPT_VALUE = new Set(['-c', '-C', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--config-env', '--super-prefix']);
// branch and tag: only listing them
const LIST_OPTS = new Set(['-a', '--all', '-r', '--remotes', '-v', '-vv', '--verbose', '--no-color', '--color', '--show-current', '--list', '-l', '-n', '--column', '--no-column', '--sort', '--format', '--merged', '--no-merged', '--contains', '--no-contains', '--points-at']);

const norm = (p) => {
  let s = String(p || '').replace(/\\/g, '/');
  if (WIN) {
    const m = /^\/([a-zA-Z])(\/|$)/.exec(s); // Git Bash: /c/Users/… is C:/Users/…
    if (m) s = `${m[1]}:/${s.slice(3)}`;
  }
  s = path.resolve(s).replace(/\\/g, '/');
  return WIN ? s.toLowerCase() : s;
};
const inside = (dir, p) => {
  const d = norm(dir);
  const x = norm(p);
  return x === d || x.startsWith(`${d}/`);
};
const hasVar = (w) => /\$|%[^%\s]+%|!\w+!/.test(w);
// Only bare .git / .git/ / .git\ / .git\\ (or regex-escaped \.git...) exclusion patterns in a piped filter.
// Never matches subpaths like .git/config or .git/HEAD, and never matches parent-folder patterns like ../.git.
const DOT_GIT_FILTER_PAT = /^\\?\.git[\\/]*$/i;
const FINDSTR_SAFE_FLAG = /^[/-][ivlrbexnmop]+$/i;
const FINDSTR_OFFLINE_FLAG = /^[/-](?:off|offline)$/i;
const FINDSTR_LITERAL_FLAG = /^[/-]c:([\s\S]*)$/i;
const FINDSTR_FILE_FLAG = /^[/-](?:[a-z]*s[a-z]*|[fgda]:.*)$/i;
const GREP_OPT_WITH_VAL = new Set(['-A', '-B', '-C', '-m', '--max-count', '--after-context', '--before-context', '--context', '--color', '--colour', '--label', '--binary-files', '--devices', '--exclude', '--exclude-dir', '--include']);
const GREP_FILE_OR_REC_FLAG = /^(?:-[a-zA-Z]*[rRf][a-zA-Z]*|--(?:recursive|dereference-recursive|file(?:=.*)?|directories(?:=.*)?))$/;

// When a piped filter (stdin only, zero file arguments) uses invert-match (/v in findstr, -v in grep/egrep/fgrep)
// to exclude ".git" lines from a listing (e.g. `dir /s /b | findstr /v .git\\` or `ls | grep -v .git`), return the
// argument indices of those bare `.git` pattern arguments so fenceOf does not mistake them for accessing `.git`.
// Any file argument (e.g. `findstr /v foo .git\\config`, `grep -v foo .git/HEAD`), missing pipe, missing invert flag,
// or recursive/file-reading flag returns an empty set so fenceOf refuses it as usual.
function pipedGitFilterArgIndices(u) {
  const empty = new Set();
  if (!u || !u.piped || !Array.isArray(u.args) || !u.args.length) return empty;
  const prog = String(u.prog || '').toLowerCase();
  if (prog === 'findstr') {
    let hasV = false;
    let hasPattern = false;
    const candidates = [];
    for (let i = 0; i < u.args.length; i++) {
      const w = String(u.args[i].text || '');
      if (!w) continue;
      if (FINDSTR_FILE_FLAG.test(w)) return empty;
      const lit = FINDSTR_LITERAL_FLAG.exec(w);
      if (lit) {
        hasPattern = true;
        if (DOT_GIT_FILTER_PAT.test(lit[1])) candidates.push(i);
        continue;
      }
      if (FINDSTR_OFFLINE_FLAG.test(w)) continue;
      if (FINDSTR_SAFE_FLAG.test(w)) {
        if (/v/i.test(w.slice(1))) hasV = true;
        continue;
      }
      if (/^[/-]/.test(w)) return empty; // unknown option: do not exempt
      if (!hasPattern) {
        hasPattern = true;
        if (DOT_GIT_FILTER_PAT.test(w)) candidates.push(i);
      } else {
        // Positional file argument after the pattern (e.g. `findstr /v foo .git\config`): never exempt
        return empty;
      }
    }
    return hasV ? new Set(candidates) : empty;
  }
  if (prog === 'grep' || prog === 'egrep' || prog === 'fgrep') {
    let hasV = false;
    let hasExplicitPattern = false;
    let hasPositionalPattern = false;
    let endOfOpts = false;
    const candidates = [];
    for (let i = 0; i < u.args.length; i++) {
      const w = String(u.args[i].text || '');
      if (!w) continue;
      if (!endOfOpts && w === '--') {
        endOfOpts = true;
        continue;
      }
      if (!endOfOpts && w.startsWith('-')) {
        if (GREP_FILE_OR_REC_FLAG.test(w)) return empty;
        if (w === '-e' || w === '--regexp') {
          hasExplicitPattern = true;
          if (i + 1 < u.args.length) {
            const pat = String(u.args[i + 1].text || '');
            if (DOT_GIT_FILTER_PAT.test(pat)) candidates.push(i + 1);
            i++;
          }
          continue;
        }
        if (w.startsWith('--regexp=')) {
          hasExplicitPattern = true;
          if (DOT_GIT_FILTER_PAT.test(w.slice('--regexp='.length))) candidates.push(i);
          continue;
        }
        if (w === '--invert-match' || /^-[a-zA-Z]*v[a-zA-Z]*$/.test(w)) {
          hasV = true;
          continue;
        }
        if (GREP_OPT_WITH_VAL.has(w)) {
          i++;
          continue;
        }
        continue;
      }
      if (!hasExplicitPattern && !hasPositionalPattern) {
        hasPositionalPattern = true;
        if (DOT_GIT_FILTER_PAT.test(w)) candidates.push(i);
      } else {
        // Positional file argument after the pattern (e.g. `grep -v foo .git/HEAD`): never exempt
        return empty;
      }
    }
    return hasV ? new Set(candidates) : empty;
  }
  return empty;
}

// git's subcommand in one part, after git's own options → { sub, rest } (sub '' for "git --version")
function gitWords(args) {
  const words = args.map((a) => a.text);
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (!w.startsWith('-')) return { sub: w.toLowerCase(), rest: words.slice(i + 1) };
    if (GIT_OPT_VALUE.has(w)) i++;
  }
  return { sub: '', rest: [] };
}

// does this git part only read? → true, or the reason it writes
function gitReads(args) {
  const { sub, rest } = gitWords(args);
  if (!sub || GIT_READ.has(sub)) return true;
  if (sub === 'branch' || sub === 'tag') {
    if (!rest.length) return true;
    if (rest.includes('--list') || rest.includes('-l') || rest.includes('--show-current')) return true;
    return rest.every((w) => LIST_OPTS.has(w.split('=')[0]));
  }
  if (sub === 'config') return rest.some((w) => ['--get', '--get-all', '--get-regexp', '--list', '-l', '--show-origin'].includes(w)) && !rest.some((w) => /^--(unset|add|replace|rename|remove|edit)|^-e$/.test(w));
  if (sub === 'stash') return rest[0] === 'list' || rest[0] === 'show';
  if (sub === 'remote') return !rest.length || rest[0] === '-v' || rest[0] === 'show' || rest[0] === 'get-url';
  return false;
}

// → null when the command may go on to its approval, or { why: 'git' | 'fence', text } (text: what the AI reads)
// own: the agent's own folder (its worktree); others: folders it must not name (the other agents' worktrees, the shared
// branch's, the user's folder, the repository's git folder); gitFiles: its own worktree's .git
export function fenceOf(command, { cwd, dialect, own, others = [], gitFiles = [] }) {
  const cmd = String(command || '');
  let parsed;
  try {
    parsed = parseCommand(cmd, dialect || (WIN ? 'cmd' : 'posix'), cwd);
  } catch {
    parsed = { units: [], opaque: [{ text: cmd }] };
  }
  for (const u of parsed.units) {
    if (u.prog === 'git' && !gitReads(u.args)) {
      const { sub } = gitWords(u.args);
      return { why: 'git', text: `Crunch Code refused this command: "git ${sub}" changes the repository, and in a Swarm the app runs git (it commits your task's files when you finish it). You may use git that only reads: status, diff, log, show, blame, grep, ls-files, rev-parse, branch / tag lists. To put a file back as it was, use swarm_revert.` };
    }
  }
  // code given as text (node -e, python -c…): git inside it cannot be read, so it is refused
  for (const o of parsed.opaque) {
    if (/(^|[^\w-])git(\.exe)?\s+[a-z]/i.test(String(o.text || ''))) return { why: 'git', text: 'Crunch Code refused this command: it runs git inside code given as text, which cannot be checked. In a Swarm the app runs git; use git that only reads as a plain command.' };
  }
  const forbidden = [...others, ...gitFiles];
  const bad = (p) => !!p && forbidden.some((d) => inside(d, p)) && !(own && inside(own, p) && !gitFiles.some((g) => inside(g, p)));
  const tell = (word) => ({ why: 'fence', text: `Crunch Code refused this command: it names ${word}, which is outside your own working folder (another agent's folder, the shared branch's folder, the user's folder, or git's own folder). Work only inside your working folder.` });
  // an absolute place written anywhere in the line (also inside code)
  const text = cmd.replace(/\\/g, '/');
  const low = WIN ? text.toLowerCase() : text;
  for (const d of forbidden) {
    const forms = [norm(d)];
    if (WIN) forms.push(`/${forms[0][0]}${forms[0].slice(2)}`); // C:/x → /c/x (Git Bash)
    const ownGit = gitFiles.includes(d);
    for (const f of forms) {
      for (let at = low.indexOf(f); at >= 0; at = low.indexOf(f, at + 1)) {
        const next = low[at + f.length];
        if (next === undefined || /[/\s"'`;&|)>]/.test(next)) {
          // the agent's own folder inside a forbidden one is fine (not its .git)
          const word = text.slice(at).split(/[\s"'`;&|)>]/)[0];
          if (ownGit || !(own && inside(own, word))) return tell(word);
        }
      }
    }
  }
  // places relative to where each part runs (cd ../agent-B, > ../agent-B/x)
  for (const u of parsed.units) {
    if (u.cwd && bad(u.cwd)) return tell(u.cwd);
    const exemptGitArgs = pipedGitFilterArgIndices(u);
    for (let i = 0; i < u.args.length; i++) {
      const w = u.args[i].text;
      if (!w || hasVar(w) || w.startsWith('-')) continue;
      if (!/[\\/]|^\.\.?$/.test(w) && !/^\.git$/i.test(w)) continue;
      if (exemptGitArgs.has(i)) continue;
      const p = path.isAbsolute(w) || /^[A-Za-z]:[\\/]/.test(w) || /^\/[a-zA-Z](\/|$)/.test(w) ? w : u.cwd ? path.join(u.cwd, w) : null;
      if (bad(p)) return tell(w);
    }
    for (const r of u.redirects || []) {
      const w = (r.word && r.word.text) || '';
      if (!w || hasVar(w) || w.startsWith('-')) continue;
      if (!/[\\/]|^\.\.?$/.test(w) && !/^\.git$/i.test(w)) continue;
      const p = path.isAbsolute(w) || /^[A-Za-z]:[\\/]/.test(w) || /^\/[a-zA-Z](\/|$)/.test(w) ? w : u.cwd ? path.join(u.cwd, w) : null;
      if (bad(p)) return tell(w);
    }
  }
  return null;
}

// ── ports ──────────────────────────────────────────────────────────────
const portFree = (port) =>
  new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)));
  });

// n ranges of 10 free ports, from `from` upward; a range with a port in use is skipped → [{ from, to }]
export async function allocPorts(n, from = 4300) {
  const out = [];
  let base = from;
  for (let i = 0; i < n; i++) {
    for (let tries = 0; tries < 300 && base + 9 < 65536; tries++, base += 10) {
      // the ten ports of a range are checked at once: a Swarm of 50–100 agents allocates up to 1000 ports
      const free = await Promise.all(Array.from({ length: 10 }, (_, p) => portFree(base + p)));

      if (free.every(Boolean)) {
        out.push({ from: base, to: base + 9 });
        base += 10;
        break;
      }
    }
  }
  return out;
}

// ── background work (our own loop's run_command with background: true) ──
export const BG_MAX = 3;
// how long a background start waits for its first output (tests: shorter)
const firstWait = () => (process.env.CRUNCH_TEST_HOOKS === '1' && Number(process.env.CRUNCH_TEST_BG_WAIT_MS) > 0 ? Number(process.env.CRUNCH_TEST_BG_WAIT_MS) : 5000);

// Read only this start's first output, even if a resumed run reused its log.
function firstOutput(log, offset) {
  let fd;
  try {
    fd = fs.openSync(log, 'r');
    const buffer = Buffer.alloc(4096);
    const bytes = fs.readSync(fd, buffer, 0, buffer.length, offset);
    return buffer.toString('utf8', 0, bytes).trim().slice(0, 3000) || '(no output yet)';
  } catch {
    return '(no output yet)';
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

// ── a process by its id (never by its name or command line) ──
// a mark that tells this process apart from a later one that gets the same id: its start time, looked up by the id
// (Windows: Get-Process -Id; Linux: /proc/<id>/stat; elsewhere: ps -p <id>). → a string, or null (no such process,
// or the start time could not be read)
export function processMark(pid) {
  const id = Number(pid);
  if (!Number.isInteger(id) || id <= 0) return Promise.resolve(null);
  if (process.platform === 'linux') {
    try {
      const stat = fs.readFileSync(`/proc/${id}/stat`, 'utf8');
      const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      // field 22: the start time, in clock ticks since the boot; with the boot's id, so that after a reboot the same
      // process id with the same tick count is not taken for it
      let boot = '';
      try {
        boot = fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
      } catch {
        boot = '';
      }
      return Promise.resolve(fields[19] ? `start:${boot}:${fields[19]}` : null);
    } catch {
      return Promise.resolve(null);
    }
  }
  const [cmd, args] = WIN
    ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `$p = Get-Process -Id ${id} -ErrorAction SilentlyContinue; if ($p) { $p.StartTime.ToUniversalTime().ToString('o') }`]]
    : ['ps', ['-o', 'lstart=', '-p', String(id)]];
  return new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true, timeout: 15000 }, (err, out) => {
      const s = String(out || '').trim();
      resolve(err || !s ? null : `start:${s}`);
    });
  });
}

// is a process with this id there (signal 0 only asks)
export function pidAlive(pid) {
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch (err) {
    return !!(err && err.code === 'EPERM');
  }
}

// stop a process and the ones it started, by its id (Windows: taskkill /T; elsewhere: its process group, which a
// background command leads), then wait up to 5 s until it is gone → true when it is gone
export async function killPid(pid) {
  const id = Number(pid);
  if (WIN) await new Promise((r) => execFile('taskkill', ['/PID', String(id), '/T', '/F'], { windowsHide: true }, () => r()));
  else {
    try {
      process.kill(-id, 'SIGTERM');
    } catch {
      try {
        process.kill(id, 'SIGTERM');
      } catch {
        /* gone */
      }
    }
  }
  for (let i = 0; i < 25 && pidAlive(id); i++) await new Promise((r) => setTimeout(r, 200));
  if (!WIN && pidAlive(id)) {
    try {
      process.kill(-id, 'SIGKILL');
    } catch {
      /* gone */
    }
  }
  return !pidAlive(id);
}

// ── the record of background commands (a Swarm's bg.json): kept while they run, so a server that stopped part-way
// stops them at its next start (recoverBackgrounds) ──
const readJson = (f) => {
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch {
    return null;
  }
};
function writeJson(f, v) {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(v, null, 2));
  fs.renameSync(tmp, f);
}

// at a server's start: each background command a record still lists is stopped when its process id is there with
// the same mark (its start time); one whose id is gone, or carries another mark (the id is some other process now), is
// only taken off the record. The file is removed. → [{ agent, n, pid, stopped }]
export async function recoverBackgrounds(file) {
  const rec = readJson(file);
  const jobs = rec && Array.isArray(rec.jobs) ? rec.jobs : [];
  const out = [];
  for (const j of jobs) {
    if (!j || !Number.isInteger(j.pid) || j.pid <= 0) continue;
    let stopped = false;
    if (j.mark && pidAlive(j.pid) && (await processMark(j.pid)) === j.mark) stopped = await killPid(j.pid);
    out.push({ agent: String(j.agent || '?'), n: Number(j.n) || 0, pid: j.pid, stopped, command: String(j.command || '').slice(0, 160) });
  }
  try {
    fs.rmSync(file, { force: true });
  } catch {
    /* left: read again next time, the same way */
  }
  return out;
}

export class Backgrounds {
  // onEvent({ agent, n, state: started | exited | stopped, command, code?, why? })
  // file: where the running ones are recorded (process id and its mark), or null
  constructor({ onEvent = () => {}, file = null } = {}) {
    this.onEvent = onEvent;
    this.file = file;
    this.byAgent = new Map(); // agent → Map n → { n, child, command, log, closed }
    this.seq = new Map(); // agent → the last number
    this.recorded = []; // { agent, n, pid, mark, command, at }
  }

  // the record on disk follows the running ones (written at once, so a server that stops part-way has it)
  record(change) {
    if (!this.file) return;
    change();
    try {
      if (this.recorded.length) writeJson(this.file, { v: 1, jobs: this.recorded });
      else fs.rmSync(this.file, { force: true });
    } catch {
      /* not written: the processes are still stopped at the Swarm's end and at STOP */
    }
  }

  list(agent) {
    return [...(this.byAgent.get(agent) || new Map()).values()];
  }

  // → { ok, output, summary } like a command's result
  async start(agent, { command, cwd, env, dir }) {
    const mine = this.byAgent.get(agent) || new Map();
    this.byAgent.set(agent, mine);
    if (mine.size >= BG_MAX) return { ok: false, summary: 'too many', output: `You already run ${mine.size} commands in the background (at most ${BG_MAX}): ${[...mine.values()].map((b) => `#${b.n} ${b.command}`).join('; ')}. Stop one with stop_background first.` };
    if (!dir) return { ok: false, summary: 'no scratch folder', output: 'A background command needs your scratch folder for its log, and there is none. Run it without background.' };
    const n = (this.seq.get(agent) || 0) + 1;
    this.seq.set(agent, n);
    const log = path.join(dir, `bg-${n}.log`);
    fs.mkdirSync(dir, { recursive: true });
    const line = WIN ? `chcp 65001>nul & ${command}` : command;
    let child;
    let fd;
    let file;
    let offset = 0;
    let runner = WIN ? 'background-win' : 'posix-shell';
    try {
      // Keep the tree root and its log alive if the server is killed. On
      // Windows a detached cmd.exe makes its children open a console, so prefer
      // `crunch-sh wrap` (crunch-proc Job Object + KILL_ON_JOB_CLOSE) when
      // available and fall back to the Node launcher (background-win.js) otherwise.
      const options = { cwd, windowsHide: true, env: { ...safeEnv(), ...(env || {}) }, detached: true };
      if (WIN) {
        fd = fs.openSync(log, 'a');
        offset = fs.fstatSync(fd).size;
        const shBin = resolveShBinary();
        if (shBin) {
          runner = 'crunch-proc';
          // Wrap the hidden launcher in `crunch-sh wrap` so the entire tree (including detached
          // grandchildren) lives inside a Windows Job Object with JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
          // while preserving exact cmd.exe quoting and avoiding holding the worktree directory open.
          child = spawn(shBin, ['wrap', '--', process.execPath, WINDOWS_BACKGROUND, cwd || process.cwd(), line], {
            ...options,
            cwd: path.dirname(WINDOWS_BACKGROUND),
            env: { ...options.env, CRUNCH_PROC_NO_WINDOW: '1' },
            stdio: ['ignore', fd, fd],
          });
          child._crunchWrapped = true;
        } else {
          // Fallback: the Node launcher must not hold the worktree open if the shell has cd'd out of it.
          child = spawn(process.execPath, [WINDOWS_BACKGROUND, cwd || process.cwd(), line], {
            ...options,
            cwd: path.dirname(WINDOWS_BACKGROUND),
            stdio: ['ignore', fd, fd],
          });
        }
      } else {
        file = fs.createWriteStream(log, { flags: 'a' });
        child = spawn(line, { ...options, shell: true });
      }
    } catch (err) {
      file?.end();
      return { ok: false, summary: 'could not start', output: `error: ${err.message}` };
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
    const b = { n, child, command: String(command).slice(0, 300), log, closed: null, runner };
    mine.set(n, b);
    let first = '';
    if (file) {
      const take = (d) => {
        file.write(d);
        if (first.length < 4000) first += d.toString('utf8');
      };
      child.stdout.on('data', take);
      child.stderr.on('data', take);
    }
    let startError = '';
    b.closed = new Promise((resolve) => {
      child.on('error', (err) => (startError = `\nerror: ${err.message}\n`));
      child.on('close', (code) => resolve(startError ? 127 : code));
    });
    b.closed.then((code) => {
      const end = `${startError}\n[exit ${code}]\n`;
      if (file) file.end(end);
      else {
        first = firstOutput(log, offset);
        try {
          fs.appendFileSync(log, end);
        } catch {
          /* the job has still ended if its log could not be updated */
        }
      }
      this.record(() => (this.recorded = this.recorded.filter((j) => !(j.agent === agent && j.n === n))));
      if (mine.get(n) === b) {
        mine.delete(n);
        if (!b.stopping) this.onEvent({ agent, n, state: 'exited', command: b.command, code });
      }
    });
    // its process id and that process's start time go on the record before anything else waits on it
    if (this.file && child.pid) {
      const mark = await processMark(child.pid);
      if (mine.get(n) === b) this.record(() => this.recorded.push({ agent, n, pid: child.pid, mark, command: b.command, at: Date.now() }));
    }
    this.onEvent({ agent, n, state: 'started', command: b.command, log: path.basename(log) });
    const wait = firstWait();
    const code = await Promise.race([b.closed, new Promise((r) => setTimeout(() => r(undefined), wait))]);
    const preview = (WIN && code === undefined ? firstOutput(log, offset) : first.trim().slice(0, 3000)) || '(no output yet)';
    if (code !== undefined) return { ok: code === 0, summary: `exited ${code}`, output: `The command ended at once (exit ${code}); it is not running in the background.\n${preview}\nIts log: ${log}` };
    return { ok: true, summary: `background #${n}`, output: `Running in the background as #${n}. Its output so far:\n${preview}\nThe rest goes into ${log} (read it with read_file). Stop it with stop_background {"n": ${n}}.` };
  }

  // stop one (its whole process tree) and wait until it is gone (up to 4 s)
  async stop(agent, n, why = 'agent') {
    const mine = this.byAgent.get(agent);
    const b = mine && mine.get(Number(n));
    if (!b) return { ok: false, summary: 'no such job', output: `There is no background command #${n} of yours running.${this.list(agent).length ? ` Running: ${this.list(agent).map((x) => `#${x.n} ${x.command}`).join('; ')}.` : ''}` };
    b.stopping = true;
    killTree(b.child);
    await Promise.race([b.closed, new Promise((r) => setTimeout(r, 4000))]);
    mine.delete(b.n);
    this.record(() => (this.recorded = this.recorded.filter((j) => !(j.agent === agent && j.n === b.n))));
    this.onEvent({ agent, n: b.n, state: 'stopped', command: b.command, why });
    return { ok: true, summary: `stopped #${b.n}`, output: `Background command #${b.n} is stopped. Its log stays in ${b.log}.` };
  }

  // every one of every agent (the Swarm ends, or STOP)
  async stopAll(why = 'end') {
    const jobs = [];
    for (const [agent, mine] of this.byAgent) for (const b of mine.values()) jobs.push(this.stop(agent, b.n, why));
    await Promise.all(jobs);
  }
}
