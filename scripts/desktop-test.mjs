// Standalone test suite for Phase 0 (CRUNCH_SUPERVISOR=desktop + DATA_DIR lock)
// and Phase 1a (crunch-sh / crunch-proc unification for tools.js grep and swarm/commands.js).
// Never touches port 3939, never imports server/index.js directly, never calls real models/APIs.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { executeTool, killTree } from '../server/tools.js';
import { Backgrounds } from '../server/swarm/commands.js';
import { isCrunchShAvailable, closeSharedShClient } from '../server/sh/client.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER_ENTRY = path.join(ROOT, 'server', 'index.js');
const WIN = process.platform === 'win32';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let passed = 0;
let failed = 0;
function check(ok, label) {
  if (ok) {
    passed++;
    console.log(`  ok   ${label}`);
  } else {
    failed++;
    console.error(`  FAIL ${label}`);
  }
}

const trackedPids = new Set();
const tempDirs = [];

function mkWorld(prefix) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(d);
  return d;
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
    s.on('error', reject);
  });
}

function pidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch (err) {
    return !!(err && err.code === 'EPERM');
  }
}

function stopPid(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0 || !pidAlive(n)) return;
  killTree({
    pid: n,
    exitCode: null,
    kill(sig = 'SIGTERM') {
      try {
        process.kill(n, sig);
      } catch {
        /* already gone */
      }
    },
  });
}

function httpJson(port, method, p, body = null, headers = {}) {
  return new Promise((resolve) => {
    const data = body ? Buffer.from(JSON.stringify(body)) : null;
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: p,
        method,
        timeout: 10000,
        headers: {
          ...(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}),
          ...headers,
        },
      },
      (res) => {
        let text = '';
        res.on('data', (c) => (text += c));
        res.on('end', () => {
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {
            json = null;
          }
          resolve({ status: res.statusCode, headers: res.headers, json, text });
        });
      },
    );
    req.on('error', () => resolve({ status: 0, headers: {}, json: null, text: '' }));
    req.on('timeout', () => req.destroy());
    req.end(data || undefined);
  });
}

async function getPagePass(port) {
  const r = await httpJson(port, 'POST', '/api/pass', {}, { Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port}` });
  const setCookie = [].concat(r.headers['set-cookie'] || []).map((c) => String(c).split(';')[0]).find((c) => c.startsWith('crunch_pass=')) || '';
  const pass = r.json && r.json.pass ? r.json.pass : '';
  return { Cookie: setCookie, 'X-Crunch-Pass': pass };
}

function spawnServer({ port, dataDir, extraArgs = [], env = {} }) {
  const child = spawn(process.execPath, [SERVER_ENTRY, ...extraArgs], {
    cwd: ROOT,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: String(port),
      CRUNCH_DATA_DIR: dataDir,
      CRUNCH_PROVIDER: 'mock',
      CRUNCH_KERNEL_FETCH: 'off',
      CRUNCH_UPDATE_CHECK: 'off',
      CRUNCH_SERVER_TAILSCALE: 'off',
      CRUNCH_USAGE_AUTO: 'off',
      CRUNCH_TEST_HARNESSES: 'off',
      ...env,
    },
  });
  if (child.pid) trackedPids.add(child.pid);

  const events = [];
  let stdoutAll = '';
  let stderrAll = '';
  let outBuf = '';
  const waiters = [];

  const notify = () => {
    for (let i = waiters.length - 1; i >= 0; i--) {
      const w = waiters[i];
      const hit = events.find(w.pred);
      if (hit) {
        waiters.splice(i, 1);
        clearTimeout(w.timer);
        w.resolve(hit);
      }
    }
  };

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    stdoutAll += chunk;
    outBuf += chunk;
    let nl;
    while ((nl = outBuf.indexOf('\n')) >= 0) {
      const line = outBuf.slice(0, nl).trim();
      outBuf = outBuf.slice(nl + 1);
      if (!line.startsWith('{')) continue;
      try {
        const obj = JSON.parse(line);
        if (obj && obj.crunch === 'supervisor') {
          events.push(obj);
          notify();
        }
      } catch {
        /* normal log */
      }
    }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    stderrAll += chunk;
  });

  const exited = new Promise((resolve) => {
    child.on('exit', (code, signal) => resolve({ code, signal }));
  });

  const waitEvent = (pred, timeoutMs = 15000) => {
    const existing = events.find(pred);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        const idx = waiters.findIndex((w) => w.resolve === resolve);
        if (idx >= 0) waiters.splice(idx, 1);
        resolve(null);
      }, timeoutMs);
      waiters.push({ pred, resolve, timer });
    });
  };

  return {
    child,
    events,
    exited,
    waitEvent,
    getStdout: () => stdoutAll,
    getStderr: () => stderrAll,
  };
}

async function waitUntil(fn, timeoutMs = 15000, stepMs = 150) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await sleep(stepMs);
  }
  return null;
}

try {
  console.log('\n[1] CRUNCH_SUPERVISOR=desktop lifecycle (ready, ping/pong, update mode, stdin quit, lock cleanup)');
  {
    const dataDir = mkWorld('crunch-desk-life-');
    const port = await getFreePort();
    const srv = spawnServer({
      port,
      dataDir,
      extraArgs: ['--open'], // must be suppressed under CRUNCH_SUPERVISOR=desktop
      env: { CRUNCH_SUPERVISOR: 'desktop' },
    });

    const ready = await srv.waitEvent((e) => e.type === 'ready');
    check(!!ready && ready.port === port && ready.pid === srv.child.pid && !!ready.bootId, 'desktop supervisor emits ready event with port/pid/bootId');

    const lockPath = path.join(dataDir, 'server.lock');
    const lockJson = fs.existsSync(lockPath) ? JSON.parse(fs.readFileSync(lockPath, 'utf8')) : null;
    check(!!lockJson && lockJson.pid === srv.child.pid && lockJson.port === port && lockJson.supervisor === 'desktop', 'server.lock created with current pid and port');

    srv.child.stdin.write(`${JSON.stringify({ type: 'ping' })}\n`);
    const pong = await srv.waitEvent((e) => e.type === 'pong');
    check(!!pong && pong.pid === srv.child.pid, 'stdin ping receives supervisor pong');

    const upd = await httpJson(port, 'GET', '/api/update');
    check(upd.status === 200 && upd.json && upd.json.mode === 'desktop', 'GET /api/update reports mode="desktop" under CRUNCH_SUPERVISOR=desktop');

    srv.child.stdin.write('quit\n');
    const quitting = await srv.waitEvent((e) => e.type === 'quitting');
    const exitRes = await Promise.race([srv.exited, sleep(8000).then(() => null)]);
    check(!!quitting && quitting.reason === 'stdin-quit', 'stdin quit emits quitting event');
    check(!!exitRes && exitRes.code === 0, `stdin quit exits cleanly with code 0 (got ${JSON.stringify(exitRes)})`);
    check(!fs.existsSync(lockPath), 'server.lock removed on graceful shutdown');
  }

  console.log('\n[2] CRUNCH_SUPERVISOR=desktop self-restart (restarted event + lock handover + quit-<pid> signal)');
  {
    const dataDir = mkWorld('crunch-desk-restart-');
    const port = await getFreePort();
    const srv = spawnServer({
      port,
      dataDir,
      env: { CRUNCH_SUPERVISOR: 'desktop', CRUNCH_TEST_HOOKS: '1' },
    });
    const ready = await srv.waitEvent((e) => e.type === 'ready');
    check(!!ready, 'restart test: initial server ready');

    const pass = await getPagePass(port);
    const r = await httpJson(port, 'POST', '/api/server/restart', { when: 'now' }, pass);
    check(r.status === 200, `POST /api/server/restart accepted (${r.status})`);

    const restarted = await srv.waitEvent((e) => e.type === 'restarted', 25000);
    if (restarted && restarted.pid) trackedPids.add(restarted.pid);
    check(!!restarted && restarted.pid > 0 && restarted.pid !== srv.child.pid && !!restarted.bootId, `old server emits supervisor restarted event (new pid=${restarted && restarted.pid})`);

    const oldExit = await Promise.race([srv.exited, sleep(10000).then(() => null)]);
    check(!!oldExit && oldExit.code === 0, `old server exits with code 0 after handover (${JSON.stringify(oldExit)})`);

    const info = await waitUntil(async () => {
      const res = await httpJson(port, 'GET', '/api/server');
      return res.status === 200 && res.json && res.json.pid === (restarted && restarted.pid) ? res.json : null;
    }, 10000);
    check(!!info, 'new server answers /api/server after handover');

    const lockPath = path.join(dataDir, 'server.lock');
    const lockJson = fs.existsSync(lockPath) ? JSON.parse(fs.readFileSync(lockPath, 'utf8')) : null;
    check(!!restarted && !!lockJson && lockJson.pid === restarted.pid, 'server.lock transferred to new pid');

    // Graceful shutdown of self-restarted server via DATA_DIR/run/quit-<pid>
    if (restarted && restarted.pid) {
      const runDir = path.join(dataDir, 'run');
      fs.mkdirSync(runDir, { recursive: true });
      fs.writeFileSync(path.join(runDir, `quit-${restarted.pid}`), 'quit\n');
      const gone = await waitUntil(() => !pidAlive(restarted.pid), 8000, 100);
      check(!!gone && !fs.existsSync(lockPath), 'self-restarted server exits cleanly via DATA_DIR/run/quit-<pid> and removes server.lock');
    } else {
      check(false, 'self-restarted server exits cleanly via DATA_DIR/run/quit-<pid> and removes server.lock');
    }
  }

  console.log('\n[3] Single-instance DATA_DIR lock (live conflict + stale lock recovery)');
  {
    const dataDir = mkWorld('crunch-desk-lock-');
    const portA = await getFreePort();
    const portB = await getFreePort();
    const srvA = spawnServer({ port: portA, dataDir, env: { CRUNCH_SUPERVISOR: 'desktop' } });
    const readyA = await srvA.waitEvent((e) => e.type === 'ready');
    check(!!readyA, 'lock test: Server A ready');

    // Second server on a DIFFERENT port sharing the SAME DATA_DIR must refuse to start.
    const srvB = spawnServer({ port: portB, dataDir, env: { CRUNCH_SUPERVISOR: 'desktop' } });
    const busyB = await srvB.waitEvent((e) => e.type === 'lock_busy', 10000);
    const exitB = await Promise.race([srvB.exited, sleep(10000).then(() => null)]);
    check(!!busyB && busyB.pid === srvA.child.pid && busyB.port === portA, 'Server B emits lock_busy naming Server A');
    check(!!exitB && exitB.code === 1, `Server B exits with code 1 (${JSON.stringify(exitB)})`);

    const aliveA = await httpJson(portA, 'GET', '/api/server');
    check(aliveA.status === 200, 'Server A stays healthy after Server B refused');

    srvA.child.stdin.write('quit\n');
    await Promise.race([srvA.exited, sleep(8000)]);

    // Write a stale lock for a non-existent PID and verify a fresh server cleans it up.
    fs.writeFileSync(path.join(dataDir, 'server.lock'), JSON.stringify({ pid: 99999999, port: 3999, bootId: 'stale' }));
    const portC = await getFreePort();
    const srvC = spawnServer({ port: portC, dataDir, env: { CRUNCH_SUPERVISOR: 'desktop' } });
    const readyC = await srvC.waitEvent((e) => e.type === 'ready', 15000);
    check(!!readyC && readyC.pid === srvC.child.pid, `stale server.lock is cleared and Server C starts cleanly${readyC ? '' : ` (events=${JSON.stringify(srvC.events)} stderr=${srvC.getStderr().slice(-200)})`}`);
    srvC.child.stdin.write('quit\n');
    await Promise.race([srvC.exited, sleep(8000)]);
  }

  console.log('\n[4] Default mode (CRUNCH_SUPERVISOR unset) remains completely unchanged');
  {
    const dataDir = mkWorld('crunch-desk-default-');
    const port = await getFreePort();
    const srv = spawnServer({ port, dataDir, env: { CRUNCH_SUPERVISOR: '' } });
    const info = await waitUntil(async () => {
      const r = await httpJson(port, 'GET', '/api/update');
      return r.status === 200 ? r.json : null;
    }, 15000);
    check(!!info && info.mode === 'git', 'default mode reports update mode="git"');
    check(srv.events.length === 0, 'default mode emits zero supervisor JSON lines on stdout');
    stopPid(srv.child.pid);
    await Promise.race([srv.exited, sleep(5000)]);
  }

  console.log('\n[5] tools.js grep via crunch-sh (linear-time rg) and grep-worker.js fallback');
  {
    const ws = mkWorld('crunch-desk-grep-');
    fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
    fs.mkdirSync(path.join(ws, 'node_modules', 'pkg'), { recursive: true });
    fs.writeFileSync(path.join(ws, 'src', 'a.txt'), 'alpha\nNEEDLE_TOKEN_123\nomega\n');
    fs.writeFileSync(path.join(ws, 'node_modules', 'pkg', 'b.txt'), 'NEEDLE_TOKEN_123 inside node_modules\n');

    const shReady = isCrunchShAvailable();
    const rFast = await executeTool('grep', { pattern: 'NEEDLE_TOKEN_\\d+' }, ws);
    check(rFast.ok && rFast.output.includes('NEEDLE_TOKEN_123') && !rFast.output.includes('node_modules'), `grep finds target and skips node_modules (${rFast.summary})`);
    if (shReady) {
      check(rFast.summary.includes('crunch-sh'), `grep uses crunch-sh built-in rg when available (${rFast.summary})`);
    } else {
      check(true, 'crunch-sh binary not built: grep skipped crunch-sh check');
    }

    // JS-only regex lookahead (rejected by Rust regex with exit 2) must fall back transparently to grep-worker.js.
    const rLookahead = await executeTool('grep', { pattern: '(?=NEEDLE)NEEDLE_TOKEN_123' }, ws);
    check(rLookahead.ok && rLookahead.output.includes('NEEDLE_TOKEN_123') && !rLookahead.summary.includes('crunch-sh'), `JS lookahead regex falls back to grep-worker.js (${rLookahead.summary})`);

    // Explicit fallback via crunchSh: false
    const rOff = await executeTool('grep', { pattern: 'NEEDLE_TOKEN_123' }, ws, null, { crunchSh: false });
    check(rOff.ok && rOff.output.includes('NEEDLE_TOKEN_123') && !rOff.summary.includes('crunch-sh'), `crunchSh:false forces grep-worker.js fallback (${rOff.summary})`);
  }

  console.log('\n[6] swarm/commands.js Backgrounds via crunch-proc wrap and background-win.js fallback');
  {
    const dir = mkWorld('crunch-desk-bg-');
    const cmd = `"${process.execPath}" -e "console.log('BG_HELLO'); setTimeout(()=>{}, 30000)"`;
    const shReady = isCrunchShAvailable();

    // Active path (crunch-proc when available on Windows)
    const bg1 = new Backgrounds();
    const s1 = await bg1.start('A', { command: cmd, cwd: dir, dir });
    const list1 = bg1.list('A');
    check(s1.ok && list1.length === 1, `Backgrounds.start succeeds (${s1.summary})`);
    if (WIN && shReady) {
      check(!!list1[0] && list1[0].runner === 'crunch-proc' && list1[0].child._crunchWrapped === true, `Windows Backgrounds uses crunch-proc wrap (runner=${list1[0] && list1[0].runner})`);
    } else {
      check(true, `non-Windows or crunch-sh unavailable (runner=${list1[0] && list1[0].runner})`);
    }
    const pid1 = list1[0]?.child?.pid;
    const stop1 = await bg1.stop('A', 1, 'test');
    const gone1 = await waitUntil(() => !pid1 || !pidAlive(pid1), 5000, 100);
    check(stop1.ok && !!gone1, 'Backgrounds.stop terminates process cleanly');

    // Fallback path with CRUNCH_SH=off
    const prevSh = process.env.CRUNCH_SH;
    process.env.CRUNCH_SH = 'off';
    try {
      const bg2 = new Backgrounds();
      const s2 = await bg2.start('B', { command: cmd, cwd: dir, dir });
      const list2 = bg2.list('B');
      check(s2.ok && list2.length === 1, `CRUNCH_SH=off fallback Backgrounds.start succeeds (${s2.summary})`);
      if (WIN) {
        check(list2[0].runner === 'background-win', `CRUNCH_SH=off falls back to background-win.js (runner=${list2[0].runner})`);
      }
      const pid2 = list2[0]?.child?.pid;
      const stop2 = await bg2.stop('B', 1, 'test');
      const gone2 = await waitUntil(() => !pid2 || !pidAlive(pid2), 5000, 100);
      check(stop2.ok && !!gone2, 'CRUNCH_SH=off fallback Backgrounds.stop terminates process cleanly');
    } finally {
      if (prevSh === undefined) delete process.env.CRUNCH_SH;
      else process.env.CRUNCH_SH = prevSh;
    }
  }
} finally {
  closeSharedShClient();
  for (const pid of trackedPids) stopPid(pid);
  await sleep(300);
  for (const d of tempDirs) {
    try {
      fs.rmSync(d, { recursive: true, force: true });
    } catch {
      /* best effort cleanup */
    }
  }
}

console.log(`\ndesktop-test: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
