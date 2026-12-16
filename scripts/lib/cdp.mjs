// A tiny Chrome DevTools Protocol client (no dependencies) and a headless Chrome / Edge launcher, for the
// browser checks (scripts/sweep.mjs, scripts/perf.mjs).
//   const b = await launchBrowser();            // null when no Chrome / Edge / Chromium is installed; throws (with
//                                               // the browser's last stderr lines) when it does not open its
//                                               // DevTools port in 60 s, after a second try
//   const page = await b.page({ width: 390, height: 844, mobile: true });
//   await page.go('http://127.0.0.1:3943/');  const v = await page.eval('document.title');
//   await page.send('Performance.getMetrics');  await page.shot('/tmp/a.png');
//   await b.close();                            // Browser.close, then (after 5 s) the process tree by its id
// Chrome is used first; Edge only when there is no Chrome (Windows 11 lists Edge's tabs in Alt+Tab, and the pages of a
// headless Edge stayed there). b.pid is the browser's process id, for a caller that has to stop it itself (a script
// killed from outside). launchBrowser({ group: true }) starts it as its own process group outside Windows, so
// process.kill(-b.pid) stops its child processes too.
//
// Profile folders, one set per browser: <root>/chrome/1, 2, … and <root>/edge/1, …. The root: CRUNCH_BROWSER_PROFILES
// or { profiles }, unless that is in the OS temp folder; else the shared <data folder>/scratch/_test-browsers (the data
// folder: CRUNCH_DATA_DIR when it is not in the OS temp folder, else ~/.crunch-code). Folders left in the temp folder
// piled up to gigabytes (2026-12-06). On this kind of Windows PC the security software makes a browser's profile folder
// refuse every other program about 40 seconds after the browser starts (read, write and delete give ACCESS_DENIED,
// although the user has full control and no process holds the files; it stays after the browser ends:
// docs/testing.md), so such a folder cannot be deleted: one shared place keeps them few, as each is used again.
// A folder is taken with a lock file next to it (1.lock: the script's and the browser's process ids, created with
// "wx" so two scripts never take the same folder). A lock is free again when neither process is running (or it is
// older than 12 hours: a process id used again by another program). close() stops the browser by its process id, then
// deletes its profile folder while it still holds the lock, then frees the lock; a folder that refuses (a file still
// held) stays and is used again by the next run. The pages open in a new browser context (like a private window):
// cookies and site storage stay in memory, so a folder used again starts every run empty. b.profile is the folder in
// use; b.close() resolves to { removed } (false: the folder stayed).
import { spawn, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const getJSON = (port, p, method = 'GET') =>
  new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path: p, method }, (res) => {
      let b = '';
      res.on('data', (c) => (b += c));
      res.on('end', () => {
        try {
          resolve(JSON.parse(b));
        } catch {
          reject(new Error(b.slice(0, 200)));
        }
      });
    });
    r.on('error', reject);
    r.setTimeout(10000, () => r.destroy(new Error(`${p} timed out`))); // a starting browser can accept and not answer
    r.end();
  });

function connect(wsUrl) {
  const u = new URL(wsUrl);
  return new Promise((resolve, reject) => {
    const req = http.request({ host: u.hostname, port: u.port, path: u.pathname, headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Key': crypto.randomBytes(16).toString('base64'), 'Sec-WebSocket-Version': '13' } });
    req.on('upgrade', (res, socket) => {
      socket.on('error', () => {}); // the browser going away at the end is not an error
      let buf = Buffer.alloc(0);
      const waiting = new Map();
      const listeners = [];
      let id = 0;
      socket.on('data', (d) => {
        buf = Buffer.concat([buf, d]);
        for (;;) {
          if (buf.length < 2) return;
          let len = buf[1] & 127;
          let off = 2;
          if (len === 126) {
            if (buf.length < 4) return;
            len = buf.readUInt16BE(2);
            off = 4;
          } else if (len === 127) {
            if (buf.length < 10) return;
            len = Number(buf.readBigUInt64BE(2));
            off = 10;
          }
          if (buf.length < off + len) return;
          const text = buf.subarray(off, off + len).toString('utf8');
          buf = buf.subarray(off + len);
          let msg;
          try {
            msg = JSON.parse(text);
          } catch {
            continue;
          }
          if (msg.id && waiting.has(msg.id)) {
            waiting.get(msg.id)(msg);
            waiting.delete(msg.id);
          } else listeners.forEach((l) => l(msg));
        }
      });
      const send = (method, params = {}, timeout = 20000) =>
        new Promise((done) => {
          const mid = ++id;
          waiting.set(mid, done);
          setTimeout(() => waiting.has(mid) && (waiting.delete(mid), done({ id: mid, error: { message: `${method} timed out` } })), timeout);
          const data = Buffer.from(JSON.stringify({ id: mid, method, params }));
          const mask = crypto.randomBytes(4);
          let head;
          if (data.length < 126) head = Buffer.from([0x81, 0x80 | data.length]);
          else if (data.length < 65536) {
            head = Buffer.alloc(4);
            head[0] = 0x81;
            head[1] = 0x80 | 126;
            head.writeUInt16BE(data.length, 2);
          } else {
            head = Buffer.alloc(10);
            head[0] = 0x81;
            head[1] = 0x80 | 127;
            head.writeBigUInt64BE(BigInt(data.length), 2);
          }
          const masked = Buffer.alloc(data.length);
          for (let i = 0; i < data.length; i++) masked[i] = data[i] ^ mask[i % 4];
          socket.write(Buffer.concat([head, mask, masked]));
        });
      resolve({ send, on: (f) => listeners.push(f), close: () => socket.destroy() });
    });
    req.on('error', reject);
    req.end();
  });
}

// Chrome first, Edge only when there is no Chrome: Windows 11 lists each Edge tab in Alt+Tab, and the pages a
// headless Edge opened stayed there (titled "Crunch Code") after the test
export function findBrowser() {
  const env = process.env.CHROME_PATH || process.env.BROWSER_PATH;
  const candidates = [
    env,
    ...(process.platform === 'win32'
      ? [path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'), path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Google', 'Chrome', 'Application', 'chrome.exe'), path.join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe'), path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'), path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe')]
      : process.platform === 'darwin'
        ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', '/Applications/Chromium.app/Contents/MacOS/Chromium']
        : ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge', '/snap/bin/chromium']),
  ].filter(Boolean);
  return candidates.find((c) => fs.existsSync(c)) || null;
}

// which browser a program is, for its own profile folders (an Edge profile and a Chrome profile are never mixed)
export function browserKind(bin) {
  const name = path.basename(String(bin || '')).toLowerCase();
  if (name.includes('edge')) return 'edge';
  if (name.includes('chromium')) return 'chromium';
  if (name.includes('chrome')) return 'chrome';
  return 'browser';
}

// is p in the OS temp folder?
const inTemp = (p) => {
  const rel = path.relative(path.resolve(os.tmpdir()), path.resolve(p));
  return !rel || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

// the folder that holds the profile folders (one folder per browser kind inside it). given: { profiles } of a caller.
// A folder in the OS temp folder is never used: the shared one instead (what is left in the temp folder is never
// deleted). The shared one is in the data folder's scratch/ (where tests may write), one for every script and session,
// so the folders that cannot be deleted are used again instead of piling up
export function profilesRoot(given = null) {
  const asked = given || process.env.CRUNCH_BROWSER_PROFILES || null;
  if (asked && !inTemp(asked)) return path.resolve(asked);
  const fromEnv = process.env.CRUNCH_DATA_DIR ? path.resolve(process.env.CRUNCH_DATA_DIR) : null;
  const data = fromEnv && !inTemp(fromEnv) ? fromEnv : path.join(os.homedir(), '.crunch-code');
  return path.join(data, 'scratch', '_test-browsers');
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// stop a process and its child processes by the process id it was started with
function killTree(pid, group) {
  try {
    if (process.platform === 'win32') execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    else process.kill(group ? -pid : pid, 'SIGKILL');
  } catch {
    // gone already
  }
}

const running = (pid) => {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM'; // it exists, it is just not ours to signal
  }
};
const LOCK_MAX_AGE = 12 * 3600 * 1000;

// is this lock still held? (an unreadable lock is a script writing it right now, unless it is old)
function held(lock) {
  try {
    const o = JSON.parse(fs.readFileSync(lock, 'utf8'));
    return Date.now() - (o.at || 0) < LOCK_MAX_AGE && (running(o.pid) || running(o.browser));
  } catch (e) {
    if (e.code === 'ENOENT') return false;
    try {
      return Date.now() - fs.statSync(lock).mtimeMs < 10000;
    } catch {
      return false;
    }
  }
}

// the first profile folder no running script or browser holds: { dir, lock }
function claimProfile(root) {
  fs.mkdirSync(root, { recursive: true });
  for (let n = 1; n <= 64; n++) {
    const lock = path.join(root, `${n}.lock`);
    for (let tries = 0; tries < 2; tries++) {
      try {
        fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, at: Date.now() }), { flag: 'wx' });
        const dir = path.join(root, String(n));
        fs.mkdirSync(dir, { recursive: true });
        return { dir, lock };
      } catch (e) {
        if (e.code !== 'EEXIST') throw e;
      }
      if (held(lock)) break;
      fs.rmSync(lock, { force: true }); // left by a script and a browser that are both gone
    }
  }
  throw new Error(`no free browser profile in ${root} (64 are held)`);
}

// How long a browser may take to open its DevTools port. A first start on a fresh Windows CI runner took more than
// 15 s (2026-12-16: ECONNREFUSED in file-view-test). CRUNCH_BROWSER_START_MS changes it.
const START_MS = Math.max(1000, Number(process.env.CRUNCH_BROWSER_START_MS) || 60000);

// a loopback port no program listens on now (the system picks it). Not a random port: one already taken makes the
// browser run without a DevTools port, and the wait then ends in ECONNREFUSED. (The browser's own pick,
// --remote-debugging-port=0, needs <profile>/DevToolsActivePort read back, and this PC's security software can refuse
// reads in a profile folder used before.)
const freePort = () =>
  new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });

// The browser's environment. On Windows, a test that points USERPROFILE at a test home (scripts/lib/feature-world.mjs)
// makes Chrome fail to find its app data folder; it then treats --user-data-dir as the default one and refuses remote
// debugging ("DevTools remote debugging requires a non-default data directory"): no DevTools port, ECONNREFUSED. The
// browser gets the account's own profile folder (os.userInfo(), not the environment). Its data stays in --user-data-dir.
function browserEnv() {
  const env = { ...process.env };
  if (process.platform === 'win32') {
    try {
      const own = os.userInfo().homedir;
      if (own) {
        for (const k of Object.keys(env)) if (k.toUpperCase() === 'USERPROFILE') delete env[k]; // (names differ only in case on Windows)
        env.USERPROFILE = own;
      }
    } catch {
      // no account information: as it is
    }
  }
  return env;
}

// one start of the browser on the profile, on a free port. Waits until /json/version answers, the browser exits, or
// START_MS passes. → { proc, exited, port, version } or { proc, exited, error } (the browser is stopped then)
async function startBrowser(bin, profile, group, onSpawn) {
  const port = await freePort();
  // no background downloads into the profile (Edge fetched about 350 MB of components into one otherwise)
  const quiet = ['--disable-background-networking', '--disable-component-update', '--disable-default-apps', '--disable-extensions', '--disable-sync', '--no-pings', '--metrics-recording-only'];
  const args = ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--no-default-browser-check', ...quiet, `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, ...(process.env.CI ? ['--no-sandbox'] : []), 'about:blank'];
  // stderr is read all the time (a full pipe would stop the browser); its last lines go into the error
  const proc = spawn(bin, args, { env: browserEnv(), stdio: ['ignore', 'ignore', 'pipe'], detached: group && process.platform !== 'win32', windowsHide: true });
  if (proc.pid) onSpawn(proc.pid);
  let tail = '';
  proc.stderr.on('data', (d) => (tail = (tail + d).slice(-2000)));
  proc.stderr.on('error', () => {});
  let failed = null;
  proc.on('error', (e) => (failed = e));
  const exited = new Promise((resolve) => proc.once('exit', (code, signal) => resolve({ code, signal })));
  const started = Date.now();
  while (Date.now() - started < START_MS) {
    if (failed || proc.exitCode !== null || proc.signalCode !== null) break;
    try {
      const version = await getJSON(port, '/json/version');
      if (version && version.webSocketDebuggerUrl) return { proc, exited, port, version };
    } catch {
      // not listening yet
    }
    await sleep(250);
  }
  const waited = Math.round((Date.now() - started) / 1000);
  const end = failed ? `could not start (${failed.code || failed.message})` : proc.exitCode !== null || proc.signalCode !== null ? `exited (${proc.exitCode ?? proc.signalCode}) after ${waited} s` : `did not answer on DevTools port ${port} within ${waited} s`;
  if (proc.exitCode === null && proc.signalCode === null && proc.pid) {
    killTree(proc.pid, group);
    await Promise.race([exited, sleep(3000)]);
  }
  const lines = tail.trim().split(/\r?\n/).slice(-6).join('\n');
  return { proc, exited, error: `headless ${path.basename(bin)} ${end}${lines ? `; its last stderr lines:\n${lines}` : ''}` };
}

export async function launchBrowser({ group = false, profiles = null } = {}) {
  const bin = findBrowser();
  if (!bin) return null;
  const kind = browserKind(bin);
  const { dir: profile, lock } = claimProfile(path.join(profilesRoot(profiles), kind));
  let mine = JSON.stringify({ pid: process.pid, at: Date.now() });
  fs.writeFileSync(lock, mine);
  const freeLock = () => {
    try {
      if (fs.readFileSync(lock, 'utf8') === mine) fs.rmSync(lock, { force: true });
    } catch {
      // removed already
    }
  };
  // a second try after a start that failed (a slow first start, a browser that quit at once); then a clear error,
  // not a browser object whose page() fails later with ECONNREFUSED
  let started;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      // the lock names the browser as soon as it runs (a script stopped while it waits leaves a held folder)
      started = await startBrowser(bin, profile, group, (pid) => {
        mine = JSON.stringify({ pid: process.pid, browser: pid, at: Date.now() });
        fs.writeFileSync(lock, mine);
      });
    } catch (e) {
      started = { error: `headless ${path.basename(bin)} could not start (${e.code || e.message})` };
    }
    if (!started.error) break;
    console.error(`browser start ${attempt}/2: ${started.error}`);
  }
  if (started.error) {
    freeLock();
    throw new Error(started.error);
  }
  const { proc, exited, port, version } = started;
  // the folder is free again once the browser is gone (not before: a second browser on a folder still in use
  // would hand its work to the first one and quit). While close() runs, close() frees it after the folder is deleted
  let closingNow = false;
  proc.on('exit', () => {
    if (!closingNow) freeLock();
  });
  proc.on('error', () => {}); // a browser that fails later shows up as a page() that fails
  // one browser context (a private window) for all the pages of this run
  let browserWs = null;
  let contextId = null;
  if (version && version.webSocketDebuggerUrl) {
    try {
      browserWs = await connect(version.webSocketDebuggerUrl);
      const r = await browserWs.send('Target.createBrowserContext', {});
      contextId = (r.result && r.result.browserContextId) || null;
    } catch {
      // an older browser: the pages open in the profile's own context
    }
  }
  // close (resolves once the browser is gone): first asks the browser to close (CDP Browser.close), so it closes its
  // pages the normal way and Windows hears that they are gone; if it is still running after `timeout` ms, it and its
  // child processes are stopped by the process id it was started with (taskkill /T /F on Windows). Then its profile
  // folder is deleted (a few tries: its child processes let go of their files a moment later), and the lock is freed.
  // → { removed }
  let closing = null;
  const close = ({ timeout = 5000 } = {}) => {
    if (!closing) {
      closingNow = true;
      closing = (async () => {
        if (proc.exitCode === null && proc.signalCode === null) {
          if (browserWs) browserWs.send('Browser.close', {}, timeout).catch(() => {});
          const gone = await Promise.race([exited.then(() => true), sleep(browserWs ? timeout : 0).then(() => false)]);
          if (!gone) {
            killTree(proc.pid, group);
            await Promise.race([exited, sleep(3000)]);
          }
        }
        if (browserWs) browserWs.close();
        let removed = false;
        if (proc.exitCode !== null || proc.signalCode !== null) {
          // a few short tries, never rmSync's own retries: those wait seconds for every file that refuses, and a
          // profile the security software keeps has a few hundred of them (the script then hung for many minutes)
          let error = null;
          for (let i = 0; i < 3 && !removed; i++) {
            if (i) await sleep(500);
            try {
              fs.rmSync(profile, { recursive: true, force: true });
            } catch (e) {
              error = e;
            }
            removed = !fs.existsSync(profile);
          }
          if (!removed) console.error(`browser profile left (could not be deleted, used again by the next run): ${profile}${error ? ` (${error.code || error.message})` : ''}`);
          freeLock();
        }
        return { removed };
      })();
    }
    return closing;
  };
  return {
    bin,
    kind,
    pid: proc.pid,
    port,
    profile,
    close,
    // Create an additional isolated browser context (separate cookies / localStorage) inside this browser.
    async createContext() {
      if (!browserWs) return { id: null, dispose: async () => {} };
      try {
        const r = await browserWs.send('Target.createBrowserContext', {});
        const id = (r.result && r.result.browserContextId) || null;
        return {
          id,
          dispose: async () => {
            if (id && browserWs) await browserWs.send('Target.disposeBrowserContext', { browserContextId: id }).catch(() => {});
          },
        };
      } catch {
        return { id: null, dispose: async () => {} };
      }
    },
    // errors: what the page threw and nobody caught (Runtime.exceptionThrown). consoleErrors: console.error calls,
    // and with logs: true also the browser's own error lines (Log.entryAdded: a module script that failed to load,
    // a request that failed), each "console: …" or "log <source>: …"
    async page({ width = 1440, height = 960, mobile = false, userAgent = null, logs = false, contextId: customCtx = undefined } = {}) {
      let wsUrl;
      let targetId = null;
      const useCtx = customCtx === undefined ? contextId : customCtx;
      if (useCtx && browserWs) {
        const r = await browserWs.send('Target.createTarget', { url: 'about:blank', browserContextId: useCtx });
        if (r.error) throw new Error(r.error.message);
        targetId = r.result.targetId;
        wsUrl = `ws://127.0.0.1:${port}/devtools/page/${targetId}`;
      } else wsUrl = (await getJSON(port, '/json/new?about:blank', 'PUT')).webSocketDebuggerUrl;
      const c = await connect(wsUrl);
      const errors = [];
      const consoleErrors = [];
      const inflight = new Map(); // requestId → url (what the page is still waiting for)
      const argText = (a) => (a.value !== undefined ? String(a.value) : a.description || a.type || '');
      c.on((m) => {
        if (m.method === 'Network.requestWillBeSent') inflight.set(m.params.requestId, m.params.request.url);
        if (m.method === 'Network.loadingFinished' || m.method === 'Network.loadingFailed') inflight.delete(m.params.requestId);
        if (m.method === 'Runtime.exceptionThrown') errors.push(`${m.params.exceptionDetails.text} ${m.params.exceptionDetails.exception ? m.params.exceptionDetails.exception.description : ''}`.slice(0, 300));
        if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') consoleErrors.push(`console: ${(m.params.args || []).map(argText).join(' ')}`.slice(0, 300));
        if (m.method === 'Log.entryAdded' && m.params.entry && m.params.entry.level === 'error') consoleErrors.push(`log ${m.params.entry.source}: ${m.params.entry.text}${m.params.entry.url ? ` (${m.params.entry.url})` : ''}`.slice(0, 300));
      });
      await c.send('Runtime.enable');
      await c.send('Page.enable');
      await c.send('Network.enable');
      if (logs) await c.send('Log.enable');
      await c.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: mobile ? 2 : 1, mobile });
      if (mobile) await c.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
      if (userAgent) await c.send('Emulation.setUserAgentOverride', { userAgent });
      return {
        errors,
        consoleErrors,
        pending: () => [...inflight.values()],
        send: (method, params) => c.send(method, params),
        async shot(file) {
          const r = await c.send('Page.captureScreenshot', { format: 'png' });
          if (r.error) throw new Error(r.error.message);
          fs.writeFileSync(file, Buffer.from(r.result.data, 'base64'));
        },
        go: (url) => {
          inflight.clear();
          return c.send('Page.navigate', { url });
        },
        async eval(expression) {
          const r = await c.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
          if (r.error) throw new Error(r.error.message);
          if (r.result && r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.exception ? r.result.exceptionDetails.exception.description : r.result.exceptionDetails.text);
          return r.result && r.result.result ? r.result.result.value : undefined;
        },
        close: () => {
          if (targetId && browserWs) browserWs.send('Target.closeTarget', { targetId }).catch(() => {});
          c.close();
        },
      };
    },
  };
}
