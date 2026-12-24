// Stopping what a harness turn started (STOP). A CLI's commands run as its children and theirs (a test run under a
// shell under the CLI). The CLI's own interrupt or child.kill() may end only the CLI or only the shell: the rest keeps
// running (on Windows a process whose parent has ended is no longer in any tree, so taskkill /T can't reach it later).
// So a STOP goes like this:
//   1. the processes under the CLI are listed first: found from the CLI's own process id through their parent's
//      process id (never by their command line), each with its start time
//   2. the CLI is asked to stop in its own way (polite: its interrupt or cancel), as before
//   3. when the CLI has exited, or after graceMs: the CLI and what runs under it now, and every listed process that
//      still runs with the same start time (a process id the system gave out again is left alone), are stopped
// Only per-turn processes come here: Claude Code, the codex app-server and the ACP agents start one process per turn,
// so no other session's commands are under them.

import { execFile } from 'node:child_process';
import path from 'node:path';
import { killTree } from '../tools.js';

const WIN = process.platform === 'win32';
const LIST_MS = 8000; // a listing that takes longer is given up (the STOP then uses killTree alone)

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (child) => !!child && !!child.pid && child.exitCode === null && child.signalCode === null;

// Windows: every process with its parent and its start time (FILETIME, UTC), from Windows PowerShell (always there)
const PS_LIST = [
  "$ProgressPreference = 'SilentlyContinue'",
  'Get-CimInstance -ClassName Win32_Process -Property ProcessId,ParentProcessId,CreationDate | ForEach-Object {',
  '  $c = 0; if ($_.CreationDate) { $c = $_.CreationDate.ToFileTimeUtc() }',
  '  [Console]::Out.WriteLine("$($_.ProcessId) $($_.ParentProcessId) $c")',
  '}',
].join('\n');

function powershell() {
  const root = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
  return path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

function run(cmd, args, env) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { windowsHide: true, maxBuffer: 16 << 20, timeout: LIST_MS, ...(env ? { env } : {}) }, (err, out) => (err ? reject(err) : resolve(String(out || ''))));
  });
}

// → Map pid → { pid, ppid, born } (born: a string; the same process has the same one in every listing)
export async function listProcs() {
  const table = new Map();
  if (WIN) {
    const enc = Buffer.from(PS_LIST, 'utf16le').toString('base64');
    const out = await run(powershell(), ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', enc]);
    for (const line of out.split(/\r?\n/)) {
      const m = line.match(/^(\d+) (\d+) (\d+)$/);
      if (m) table.set(Number(m[1]), { pid: Number(m[1]), ppid: Number(m[2]), born: m[3] });
    }
  } else {
    const out = await run('ps', ['-A', '-o', 'pid=,ppid=,lstart='], { ...process.env, LC_ALL: 'C' });
    for (const line of out.split('\n')) {
      const m = line.match(/^\s*(\d+)\s+(\d+)\s+(\S.*\S)\s*$/);
      if (m) table.set(Number(m[1]), { pid: Number(m[1]), ppid: Number(m[2]), born: m[3] });
    }
  }
  return table;
}

// started no earlier than its parent: on Windows a parent process id stays on a process after that parent has ended,
// and the id can be given to a newer process, which is then not its parent (POSIX gives such a process a new parent)
function after(kid, parent) {
  if (!WIN) return true;
  try {
    return BigInt(kid.born) >= BigInt(parent.born);
  } catch {
    return false;
  }
}

// → the processes under rootPid in the listing (not rootPid itself), parents before their children
export function treeUnder(table, rootPid) {
  const root = table.get(rootPid);
  if (!root) return [];
  const kids = new Map();
  for (const p of table.values()) {
    if (p.pid === p.ppid) continue;
    if (!kids.has(p.ppid)) kids.set(p.ppid, []);
    kids.get(p.ppid).push(p);
  }
  const out = [];
  const seen = new Set([rootPid]);
  const queue = [root];
  while (queue.length) {
    const parent = queue.shift();
    for (const kid of kids.get(parent.pid) || []) {
      if (seen.has(kid.pid) || !after(kid, parent)) continue;
      seen.add(kid.pid);
      out.push(kid);
      queue.push(kid);
    }
  }
  return out;
}

// the entries of `listed` that still run as the same process (same id, same start time) in `table`
function stillThere(table, listed) {
  return listed.filter((p) => {
    const now = table.get(p.pid);
    return now && now.born === p.born;
  });
}

function taskkill(pids) {
  const args = ['/F'];
  for (const pid of pids) args.push('/PID', String(pid));
  return new Promise((resolve) => execFile('taskkill', args, { windowsHide: true }, () => resolve()));
}

function signal(pids, sig) {
  for (const pid of pids) {
    try {
      process.kill(pid, sig);
    } catch {
      /* gone already */
    }
  }
}

// stop exactly these processes (no /T: what runs under them is in the list already, found with the start-time check)
async function stopExactly(targets, list) {
  const pids = [...new Set(targets.map((p) => p.pid))].filter((pid) => pid !== process.pid);
  if (!pids.length) return 0;
  if (WIN) {
    for (let i = 0; i < pids.length; i += 40) await taskkill(pids.slice(i, i + 40));
    return pids.length;
  }
  signal(pids, 'SIGTERM');
  await sleep(1500);
  const table = await list().catch(() => null);
  const left = table ? stillThere(table, targets) : [];
  signal(left.map((p) => p.pid), 'SIGKILL');
  return pids.length;
}

// stopTurnTree(child, { polite, graceMs }) → Promise<{ listed, stopped }>, settled once everything is stopped
// polite: asks the CLI to stop in its own way; called after the listing (the tree is still whole then)
// list: the process listing (the tests give their own)
export function stopTurnTree(child, { polite = null, graceMs = 2500, list = listProcs } = {}) {
  const ask = () => {
    try {
      if (polite) polite();
    } catch {
      /* the CLI is gone: its exit ends the wait */
    }
  };
  if (!alive(child)) {
    ask();
    const done = Promise.resolve({ listed: 0, stopped: 0 });
    done.listed = Promise.resolve();
    return done;
  }
  let markListed;
  const listedReady = new Promise((resolve) => {
    markListed = resolve;
  });
  const first = Promise.race([list().catch(() => null), sleep(LIST_MS).then(() => null)]);
  const p = first.then((table) => {
    const root = table ? table.get(child.pid) : null;
    const listed = root ? treeUnder(table, child.pid) : [];
    markListed();
    ask();
    return new Promise((resolve) => {
      let over = false;
      const finish = async () => {
        if (over) return;
        over = true;
        clearTimeout(timer);
        child.removeListener('exit', finish);
        const now = await Promise.race([list().catch(() => null), sleep(LIST_MS).then(() => null)]);
        if (!now) {
          // no listing: the CLI's tree as killTree finds it (what has lost its parent stays)
          if (alive(child)) killTree(child);
          return resolve({ listed: listed.length, stopped: alive(child) ? 1 : 0 });
        }
        const targets = [];
        const add = (p) => {
          targets.push(p);
          for (const q of treeUnder(now, p.pid)) targets.push(q);
        };
        const cli = now.get(child.pid);
        if (alive(child) && cli && (!root || cli.born === root.born)) add(cli);
        for (const p of stillThere(now, listed)) add(p);
        const stopped = await stopExactly(targets, list);
        resolve({ listed: listed.length, stopped });
      };
      const timer = setTimeout(finish, graceMs);
      if (!alive(child)) finish();
      else child.once('exit', finish);
    });
  });
  p.listed = listedReady;
  return p;
}

// waits for a STOP's tree to be gone, at most ms (a turn ends after it: the next one starts on a quiet machine)
export function settleStop(stopping, ms = 12000) {
  if (!stopping) return Promise.resolve();
  return Promise.race([stopping.catch(() => {}), sleep(ms)]);
}
