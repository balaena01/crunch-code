// A throwaway Crunch Code server for the browser scripts (scripts/perf.mjs, scripts/shot.mjs): its own data folder,
// the fake AIs from scripts/fixtures, CRUNCH_USAGE_AUTO=off. No real model is called and the real data folder is not
// touched. Port 3939 (the server in daily use) is refused.
//
//   const keep = keeper();                       // what this script started, stopped by the remembered process ids
//   const srv = await startServer({ root, world, port: 3943, keep });   // → { pid, ws, base }
//   keep.track(browser.pid, 'browser', group);   // anything else this script starts
//   await keep.stopAndWait(srv.pid);  await keep.removeDir(world);
//
// keeper() stops everything it tracks when the script ends (a normal end, process.exit, a failure that reaches
// 'exit'). If the script itself is killed from outside (no exit handler runs then), a small watcher process started
// next to each tracked process stops it: the watcher holds a pipe from this script, and when the pipe closes it stops
// the process id it was given, with its child processes. A script that stops a process itself stops that watcher
// first with a plain kill (then the watcher's own code does not run). Nothing is ever found by its command line.
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { ACP_AGENTS } from '../../server/harness/acp-list.js';
import { passFor, forgetPass, passHeaders, changes } from './page-pass.mjs';
import { notTestDir } from './test-paths.mjs';

export const DAILY_PORT = 3939;

// every trial ACP agent (server/harness/acp-list.js) starts the fake ACP CLI, so a real one installed on this PC is
// never used by a test or a screenshot: { CRUNCH_ANTIGRAVITY_BIN: <fake-acp.mjs>, … }. The pictures the fake
// "Antigravity" draws for the character studio go to a folder in the OS temp folder (one per test script), never to
// the real ~/.gemini/antigravity-cli/brain (server/characters/backends.js reads CRUNCH_ANTIGRAVITY_BRAIN)
export const fakeAcpAgents = (fixtures) => ({
  ...Object.fromEntries(ACP_AGENTS.map((a) => [`CRUNCH_${a.binEnv}`, path.join(fixtures, 'fake-acp.mjs')])),
  CRUNCH_ANTIGRAVITY_BRAIN: path.join(os.tmpdir(), `crunch-fake-agy-brain-${process.pid}`),
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function killTree(pid, group) {
  try {
    if (process.platform === 'win32') execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
    else process.kill(group ? -pid : pid, 'SIGKILL');
  } catch {
    // already gone
  }
}

const WATCHER = `
const pid = Number(process.argv[1]);
const done = () => {
  try {
    if (process.platform === 'win32') require('child_process').execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
    else process.kill(-pid, 'SIGKILL');
  } catch {}
  process.exit(0);
};
process.stdin.on('end', done);
process.stdin.on('error', done);
process.stdin.on('data', () => {});
process.stdin.resume();
`;

export const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

// log: where "started <name>: pid <n>" goes (console.log by default; null: nowhere)
export function keeper({ log = console.log } = {}) {
  const live = new Map(); // pid → { name, group (its own process group outside Windows), watcher }
  const dirs = new Set(); // throwaway folders to remove at the end
  const track = (pid, name, group = false) => {
    const w = spawn(process.execPath, ['-e', WATCHER, String(pid)], { detached: true, stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
    w.unref();
    w.stdin.on('error', () => {});
    w.stdin.unref();
    live.set(pid, { name, group, watcher: w.pid });
    if (log) log(`  started ${name}: pid ${pid}`);
  };
  const stop = (pid) => {
    const p = live.get(pid);
    if (!p) return;
    try {
      process.kill(p.watcher);
    } catch {
      // the watcher is gone already
    }
    killTree(pid, p.group);
    live.delete(pid);
  };
  // stop it and wait (up to 5 s) until the process is gone, so its files are no longer held
  const stopAndWait = async (pid) => {
    stop(pid);
    for (let i = 0; i < 50 && alive(pid); i++) await sleep(100);
  };
  // a folder whose files a process that is just going away may still hold (a browser's child processes take a few
  // seconds): quick tries for up to about 5 s. (rmSync's own maxRetries waits up to seconds per held file.)
  const removeDir = async (dir) => {
    for (let i = 0; i < 10 && fs.existsSync(dir); i++) {
      try {
        await fs.promises.rm(dir, { recursive: true, force: true });
      } catch {
        await sleep(500);
      }
    }
    if (fs.existsSync(dir) && log) log(`  (could not remove ${dir})`);
    dirs.delete(dir);
  };
  // on the way out (synchronous): stop everything, one quick try at the folders
  const stopAll = () => {
    for (const pid of [...live.keys()]) stop(pid);
    for (const dir of [...dirs]) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // still held: the temp folder keeps it
      }
    }
    dirs.clear();
  };
  process.on('exit', stopAll); // also runs on process.exit() and a normal end (synchronous)
  return { track, stop, stopAndWait, removeDir, stopAll, dirs, live };
}

// one JSON request to a local server → the parsed answer (or the text). A change carries the page pass, as from the
// page (scripts/lib/page-pass.mjs); a pass the server no longer knows is asked for again once
const requestOnce = (port, method, p, body, pass) =>
  new Promise((resolve, reject) => {
    const data = body ? Buffer.from(JSON.stringify(body)) : null;
    const r = http.request({ host: '127.0.0.1', port, path: p, method, headers: { ...(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}), ...passHeaders(pass) } }, (res) => {
      let b = '';
      res.on('data', (c) => (b += c));
      res.on('end', () => {
        try {
          resolve(JSON.parse(b));
        } catch {
          resolve(b);
        }
      });
    });
    r.on('error', reject);
    r.setTimeout(5000, () => r.destroy(new Error('timeout')));
    r.end(data || undefined);
  });
// (an older copy of Crunch Code — perf.mjs --base, a commit copy — has no page pass: its changes go without one)
export async function request(port, method, p, body) {
  if (!changes(method)) return requestOnce(port, method, p, body, null);
  const pass = () => passFor(port).catch(() => null);
  const out = await requestOnce(port, method, p, body, await pass());
  if (!(out && out.pass === 'needed')) return out;
  forgetPass(port);
  return requestOnce(port, method, p, body, await pass());
}

export const portAnswers = (port) =>
  request(port, 'GET', '/api/config').then(
    () => true,
    () => false,
  );

// root: the copy of Crunch Code to start (server/index.js in it); world: a folder for its data and its project
// (made here, removed by the caller); fixtures: the fake AIs (root's own, or `fallbackFixtures`); env: more variables.
// → { pid, ws, base }. Waits until the server answers and the harness checks are done.
export async function startServer({ root, world, port, keep, fallbackFixtures = null, env: extra = {} }) {
  if (Number(port) === DAILY_PORT) throw new Error('port 3939 is the server in daily use: use another port (3943, 3944)');
  // its data folder: in the system temp folder, never ~/.crunch-code (docs/testing.md); else nothing starts
  const notTest = notTestDir(path.join(world, 'data'));
  if (notTest) throw new Error(`a test server's data folder must be a test folder (${path.join(world, 'data')}: ${notTest}): make the world with fs.mkdtempSync(path.join(os.tmpdir(), …))`);
  if (await portAnswers(port)) throw new Error(`port ${port} already answers (a server that is not this script's): use another port`);
  forgetPass(port); // a page pass from an earlier server on this port (another data folder) is not this one's
  const ws = path.join(world, 'project');
  fs.mkdirSync(ws, { recursive: true });
  if (!fs.existsSync(path.join(ws, 'README.md'))) fs.writeFileSync(path.join(ws, 'README.md'), '# demo\n');
  const own = path.join(root, 'scripts', 'fixtures');
  const F = fs.existsSync(own) || !fallbackFixtures ? own : fallbackFixtures;
  const env = {
    ...process.env,
    PORT: String(port),
    CRUNCH_PROVIDER: 'mock',
    CRUNCH_WORKSPACE: ws,
    CRUNCH_DATA_DIR: path.join(world, 'data'),
    // the storage (server/storage.js) looks at a temp folder of the world's, never at this PC's real one
    CRUNCH_TEST_TEMP_ROOT: path.join(world, 'temp'),
    CRUNCH_MOCK_SPEED: '4',
    CRUNCH_AUTO_APPROVE: '',
    CRUNCH_USAGE_AUTO: 'off',
    CRUNCH_CLAUDE_BIN: path.join(F, 'fake-claude.mjs'),
    CRUNCH_CODEX_BIN: path.join(F, 'fake-codex.mjs'),
    CRUNCH_GROK_BIN: path.join(F, 'fake-acp.mjs'),
    CRUNCH_GEMINI_BIN: path.join(F, 'fake-acp.mjs'),
    ...fakeAcpAgents(F),
    GEMINI_API_KEY: 'fake-gemini-key',
    FAKE_ACP_SIGNIN: '1',
    ...extra,
  };
  const group = process.platform !== 'win32';
  const server = spawn(process.execPath, [path.join(root, 'server', 'index.js')], { cwd: root, env, stdio: 'ignore', detached: group, windowsHide: true });
  keep.track(server.pid, 'server', group);
  let exited = null;
  server.on('exit', (code) => (exited = code));
  for (let i = 0; i < 120 && !(await portAnswers(port)); i++) {
    if (exited !== null) throw new Error(`the server stopped while starting (exit ${exited})`);
    await sleep(250);
  }
  if (!(await portAnswers(port))) throw new Error('the server did not answer');
  for (let i = 0; i < 80; i++) {
    const hx = (await request(port, 'GET', '/api/harnesses')).harnesses || [];
    if (hx.length && hx.every((h) => h.checkedAt && !h.checking)) break;
    await sleep(250);
  }
  return { pid: server.pid, ws, base: `http://127.0.0.1:${port}` };
}
