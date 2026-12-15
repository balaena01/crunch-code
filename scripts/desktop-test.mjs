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
import { stageDesktop, checkVersionSync } from './desktop-stage.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER_ENTRY = path.join(ROOT, 'server', 'index.js');
const WIN = process.platform === 'win32';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SCRATCH_BASE = process.env.CRUNCH_SCRATCH && fs.existsSync(process.env.CRUNCH_SCRATCH)
  ? process.env.CRUNCH_SCRATCH
  : os.tmpdir();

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
  const d = fs.mkdtempSync(path.join(SCRATCH_BASE, prefix));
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

  console.log('\n[7] Desktop bundle staging (scripts/desktop-stage.mjs + version sync)');
  const stagedRoot = mkWorld('crunch-desk-stage-');
  const stagedDir = path.join(stagedRoot, 'staged');
  {
    const ver = checkVersionSync();
    check(ver.ok, `package.json / tauri.conf.json / desktop/Cargo.toml versions match (${ver.packageJson})`);

    const manifest = await stageDesktop({
      outDir: stagedDir,
      nodeSystem: true,
      requireSh: isCrunchShAvailable(),
      log: () => {},
    });
    const nodeName = WIN ? 'node.exe' : 'node';
    const shName = WIN ? 'crunch-sh.exe' : 'crunch-sh';
    check(fs.existsSync(path.join(stagedDir, 'package.json')), 'staged bundle contains package.json');
    check(fs.existsSync(path.join(stagedDir, 'server', 'index.js')), 'staged bundle contains server/index.js');
    check(fs.existsSync(path.join(stagedDir, 'web', 'index.html')), 'staged bundle contains web/index.html');
    const locale = 'web/js/locales/extensions.js';
    const resources = JSON.parse(fs.readFileSync(path.join(ROOT, 'desktop', 'tauri.conf.json'), 'utf8')).bundle.resources;
    check(resources['staged/'] === 'staged/' && fs.existsSync(path.join(stagedDir, locale)) &&
      fs.readFileSync(path.join(ROOT, locale)).equals(fs.readFileSync(path.join(stagedDir, locale))),
      'Tauri bundles the current Search locale in staged resources');
    const wasm = 'web/assets/ultimate/dynamics.wasm';
    const stagedWasm = path.join(stagedDir, wasm);
    check(fs.existsSync(path.join(ROOT, wasm)) && fs.existsSync(stagedWasm) &&
      fs.readFileSync(path.join(ROOT, wasm)).equals(fs.readFileSync(stagedWasm)),
      'staged ULTIMATE dynamics.wasm matches the source file byte for byte');
    check(fs.existsSync(path.join(stagedDir, 'art', 'characters', 'prompts', 'cutin.txt')), 'staged bundle contains character prompt templates');
    check(fs.existsSync(path.join(stagedDir, 'binaries', nodeName)), `staged bundle contains binaries/${nodeName}`);
    if (isCrunchShAvailable()) {
      check(fs.existsSync(path.join(stagedDir, 'binaries', shName)), `staged bundle contains binaries/${shName}`);
    }
    check(!fs.existsSync(path.join(stagedDir, 'docs')), 'staged bundle excludes docs/');
    check(!fs.existsSync(path.join(stagedDir, 'scripts')), 'staged bundle excludes scripts/');
    check(!fs.existsSync(path.join(stagedDir, 'art', 'characters', 'kujira')), 'staged bundle excludes raw character art');
    check(manifest.files > 100 && manifest.totalBytes > 1024 * 1024, `staged manifest records ${manifest.files} files (${(manifest.totalBytes / 1024 / 1024).toFixed(2)} MB)`);
  }

  console.log('\n[8] Compiled crunch-desktop E2E (bundled staged payload -> /api/health 200 -> quit & --stop-running)');
  {
    const deskExeName = WIN ? 'crunch-desktop.exe' : 'crunch-desktop';
    const envDeskBin = String(process.env.CRUNCH_DESKTOP_BIN || '').trim();
    const deskBin = envDeskBin
      ? (fs.existsSync(path.resolve(ROOT, envDeskBin)) ? path.resolve(ROOT, envDeskBin) : null)
      : [
          path.join(ROOT, 'desktop', 'target', 'release', deskExeName),
          path.join(ROOT, 'desktop', 'target', 'debug', deskExeName),
        ]
          .filter((p) => fs.existsSync(p))
          .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];

    if (!deskBin) {
      if (process.env.CRUNCH_DESKTOP_REQUIRE === '1') {
        check(false, `crunch-desktop binary not found (${envDeskBin || `desktop/target/{release,debug}/${deskExeName}`})`);
      } else {
        check(true, `crunch-desktop binary not built (${deskExeName}): skipped [8] compiled E2E (set CRUNCH_DESKTOP_REQUIRE=1 to require)`);
      }
    } else {
      console.log(`  using binary: ${deskBin}`);
      const spawnDesktopHeadless = (port, dataDir, extraEnv = {}) => {
        const child = spawn(deskBin, ['--headless-check'], {
          cwd: stagedRoot,
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
          env: {
            ...process.env,
            HOST: '127.0.0.1',
            PORT: String(port),
            CRUNCH_DATA_DIR: dataDir,
            CRUNCH_RESOURCE_DIR: stagedRoot,
            CRUNCH_NODE_BIN: '',
            CRUNCH_SERVER_ENTRY: '',
            CRUNCH_SH: '',
            CRUNCH_KERNEL: '',
            CRUNCH_PROVIDER: 'mock',
            CRUNCH_KERNEL_FETCH: 'off',
            CRUNCH_UPDATE_CHECK: 'off',
            CRUNCH_SERVER_TAILSCALE: 'off',
            CRUNCH_USAGE_AUTO: 'off',
            CRUNCH_TEST_HARNESSES: 'off',
            ...extraEnv,
          },
        });
        if (child.pid) trackedPids.add(child.pid);
        const evs = [];
        let buf = '';
        let stderr = '';
        const waiters = [];
        const flush = () => {
          for (let i = waiters.length - 1; i >= 0; i--) {
            const w = waiters[i];
            const hit = evs.find(w.pred);
            if (hit) {
              waiters.splice(i, 1);
              clearTimeout(w.timer);
              w.resolve(hit);
            }
          }
        };
        child.stdout.setEncoding('utf8');
        child.stdout.on('data', (c) => {
          buf += c;
          let nl;
          while ((nl = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, nl).trim();
            buf = buf.slice(nl + 1);
            if (!line.startsWith('{')) continue;
            try {
              const obj = JSON.parse(line);
              if (obj && obj.crunch === 'desktop') {
                evs.push(obj);
                flush();
              }
            } catch {
              /* ignore */
            }
          }
        });
        child.stderr.setEncoding('utf8');
        child.stderr.on('data', (c) => (stderr += c));
        const exited = new Promise((r) => child.on('exit', (code, signal) => r({ code, signal })));
        const waitEv = (pred, ms = 20000) => {
          const hit = evs.find(pred);
          if (hit) return Promise.resolve(hit);
          return new Promise((resolve) => {
            const timer = setTimeout(() => {
              const i = waiters.findIndex((w) => w.resolve === resolve);
              if (i >= 0) waiters.splice(i, 1);
              resolve(null);
            }, ms);
            waiters.push({ pred, resolve, timer });
          });
        };
        return { child, exited, waitEv, getStderr: () => stderr };
      };

      // (a) Full E2E: bundled node.exe + staged server/web/crunch-sh -> /api/health 200 -> quit -> 0 surviving
      const dataDir1 = mkWorld('crunch-desk-e2e1-');
      const port1 = await getFreePort();
      const d1 = spawnDesktopHeadless(port1, dataDir1);
      const ready1 = await d1.waitEv((e) => e.type === 'ready');
      if (ready1 && ready1.pid) trackedPids.add(ready1.pid);
      check(!!ready1 && ready1.url === `http://127.0.0.1:${port1}`, `crunch-desktop starts bundled server and emits ready (${ready1 ? ready1.url : d1.getStderr().slice(-200)})`);
      if (ready1) {
        const norm = (p) => path.resolve(String(p || '')).toLowerCase();
        check(norm(ready1.node).startsWith(norm(stagedDir)), `crunch-desktop resolved bundled node.exe (${ready1.node})`);
        check(norm(ready1.server).startsWith(norm(stagedDir)), `crunch-desktop resolved bundled server/index.js (${ready1.server})`);
        if (isCrunchShAvailable()) {
          check(norm(ready1.crunchSh).startsWith(norm(stagedDir)), `crunch-desktop resolved bundled crunch-sh.exe (${ready1.crunchSh})`);
        }
        const health = await httpJson(port1, 'GET', '/api/health');
        check(health.status === 200 && health.json && health.json.ok === true && health.json.pid === ready1.pid, `GET /api/health returns 200 ok for bundled server (status=${health.status})`);
        const upd = await httpJson(port1, 'GET', '/api/update');
        check(upd.status === 200 && upd.json && upd.json.mode === 'desktop', 'bundled server reports update mode="desktop"');
      }

      d1.child.stdin.write('quit\n');
      const stopped1 = await d1.waitEv((e) => e.type === 'stopped', 10000);
      const exit1 = await Promise.race([d1.exited, sleep(10000).then(() => null)]);
      check(!!stopped1 && stopped1.surviving === 0, `crunch-desktop graceful quit leaves 0 surviving Job Object processes (${JSON.stringify(stopped1)})`);
      check(!!exit1 && exit1.code === 0, `crunch-desktop exits cleanly with code 0 (${JSON.stringify(exit1)})`);
      check(!ready1 || !pidAlive(ready1.pid), 'bundled Node server PID is dead after quit');
      check(!fs.existsSync(path.join(dataDir1, 'server.lock')), 'server.lock removed after bundled shutdown');

      // (b) NSIS preinstall/uninstall hook check: `crunch-desktop --stop-running --data-dir <dir>`
      const dataDir2 = mkWorld('crunch-desk-e2e2-');
      const port2 = await getFreePort();
      const d2 = spawnDesktopHeadless(port2, dataDir2);
      const ready2 = await d2.waitEv((e) => e.type === 'ready');
      if (ready2 && ready2.pid) trackedPids.add(ready2.pid);
      check(!!ready2, 'NSIS hook test: second bundled server ready');
      if (ready2) {
        const stopHook = spawn(deskBin, ['--stop-running', '--data-dir', dataDir2], {
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        });
        const hookExit = await new Promise((r) => stopHook.on('exit', (code) => r(code)));
        const serverDead = await waitUntil(() => !pidAlive(ready2.pid), 8000, 100);
        check(hookExit === 0 && !!serverDead && !fs.existsSync(path.join(dataDir2, 'server.lock')), 'crunch-desktop --stop-running stops running server via server.lock PID and cleans lock');
      }
      d2.child.stdin.write('quit\n');
      await Promise.race([d2.exited, sleep(5000)]);

      // (c) Windows verbatim (\\?\) resource_dir regression: Tauri v2's resource_dir() returns \\?\C:\...
      // Verify crunch-desktop strips \\?\ before passing paths to Node 22 (avoids EISDIR in fs.realpathSync).
      if (WIN) {
        const dataDir3 = mkWorld('crunch-desk-e2e-verbatim-');
        const port3 = await getFreePort();
        const verbatimResourceDir = `\\\\?\\${path.resolve(stagedRoot)}`;
        const d3 = spawnDesktopHeadless(port3, dataDir3, {
          CRUNCH_RESOURCE_DIR: verbatimResourceDir,
        });
        const ready3 = await d3.waitEv((e) => e.type === 'ready');
        if (ready3 && ready3.pid) trackedPids.add(ready3.pid);
        check(
          !!ready3 && ready3.url === `http://127.0.0.1:${port3}`,
          `crunch-desktop starts bundled server from verbatim CRUNCH_RESOURCE_DIR (${ready3 ? ready3.url : d3.getStderr().slice(-240)})`,
        );
        if (ready3) {
          const norm = (p) => path.resolve(String(p || '')).toLowerCase();
          check(!String(ready3.node || '').startsWith('\\\\?\\'), `verbatim resource_dir stripped from node path (${ready3.node})`);
          check(!String(ready3.server || '').startsWith('\\\\?\\'), `verbatim resource_dir stripped from server path (${ready3.server})`);
          check(norm(ready3.node).startsWith(norm(stagedDir)), `verbatim resource_dir resolves bundled node.exe (${ready3.node})`);
          check(norm(ready3.server).startsWith(norm(stagedDir)), `verbatim resource_dir resolves bundled server/index.js (${ready3.server})`);
          if (isCrunchShAvailable()) {
            check(!String(ready3.crunchSh || '').startsWith('\\\\?\\'), `verbatim resource_dir stripped from crunch-sh path (${ready3.crunchSh})`);
            check(norm(ready3.crunchSh).startsWith(norm(stagedDir)), `verbatim resource_dir resolves bundled crunch-sh.exe (${ready3.crunchSh})`);
          }
          const health3 = await httpJson(port3, 'GET', '/api/health');
          check(
            health3.status === 200 && health3.json && health3.json.ok === true && health3.json.pid === ready3.pid,
            `GET /api/health returns 200 ok under verbatim CRUNCH_RESOURCE_DIR (status=${health3.status})`,
          );
        }
        d3.child.stdin.write('quit\n');
        const stopped3 = await d3.waitEv((e) => e.type === 'stopped', 10000);
        const exit3 = await Promise.race([d3.exited, sleep(10000).then(() => null)]);
        check(!!stopped3 && stopped3.surviving === 0, `verbatim resource_dir run exits with 0 surviving processes (${JSON.stringify(stopped3)})`);
        check(!!exit3 && exit3.code === 0, `verbatim resource_dir run exits cleanly with code 0 (${JSON.stringify(exit3)})`);
        check(!ready3 || !pidAlive(ready3.pid), 'verbatim resource_dir Node server PID is dead after quit');
        check(!fs.existsSync(path.join(dataDir3, 'server.lock')), 'verbatim resource_dir server.lock removed after shutdown');
      }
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
