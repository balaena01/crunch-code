// A tiny Chrome DevTools Protocol client (no dependencies) and a headless Chrome / Edge launcher, for the
// browser checks (scripts/sweep.mjs, scripts/perf.mjs).
//   const b = await launchBrowser();            // null when no Chrome / Edge / Chromium is installed
//   const page = await b.page({ width: 390, height: 844, mobile: true });
//   await page.go('http://127.0.0.1:3943/');  const v = await page.eval('document.title');
//   await page.send('Performance.getMetrics');  await page.shot('/tmp/a.png');
//   b.close();
// b.pid is the browser's process id and b.profile its throwaway profile folder, for a caller that has to stop it
// itself (a script that fails half way). launchBrowser({ group: true }) starts it as its own process group outside
// Windows, so process.kill(-b.pid) stops its child processes too; profileRoot puts the profile folder there
// instead of the system temp folder.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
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

export function findBrowser() {
  const env = process.env.CHROME_PATH || process.env.BROWSER_PATH;
  const candidates = [
    env,
    ...(process.platform === 'win32'
      ? [path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'), path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'), path.join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe')]
      : process.platform === 'darwin'
        ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', '/Applications/Chromium.app/Contents/MacOS/Chromium']
        : ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge', '/snap/bin/chromium']),
  ].filter(Boolean);
  return candidates.find((c) => fs.existsSync(c)) || null;
}

export async function launchBrowser({ group = false, profileRoot = os.tmpdir() } = {}) {
  const bin = findBrowser();
  if (!bin) return null;
  const profile = fs.mkdtempSync(path.join(profileRoot, 'crunch-browser-'));
  const port = 9400 + Math.floor(Math.random() * 400);
  const args = ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--no-default-browser-check', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, ...(process.env.CI ? ['--no-sandbox'] : []), 'about:blank'];
  const proc = spawn(bin, args, { stdio: 'ignore', detached: group && process.platform !== 'win32' });
  for (let i = 0; i < 60; i++) {
    try {
      await getJSON(port, '/json/version');
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  const close = () => {
    try {
      proc.kill();
    } catch {
      // gone already
    }
    setTimeout(() => fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 }), 800);
  };
  return {
    bin,
    pid: proc.pid,
    profile,
    close,
    async page({ width = 1440, height = 960, mobile = false, userAgent = null } = {}) {
      const target = await getJSON(port, '/json/new?about:blank', 'PUT');
      const c = await connect(target.webSocketDebuggerUrl);
      const errors = [];
      const inflight = new Map(); // requestId → url (what the page is still waiting for)
      c.on((m) => {
        if (m.method === 'Network.requestWillBeSent') inflight.set(m.params.requestId, m.params.request.url);
        if (m.method === 'Network.loadingFinished' || m.method === 'Network.loadingFailed') inflight.delete(m.params.requestId);
        if (m.method === 'Runtime.exceptionThrown') errors.push(`${m.params.exceptionDetails.text} ${m.params.exceptionDetails.exception ? m.params.exceptionDetails.exception.description : ''}`.slice(0, 300));
      });
      await c.send('Runtime.enable');
      await c.send('Page.enable');
      await c.send('Network.enable');
      await c.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: mobile ? 2 : 1, mobile });
      if (mobile) await c.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
      if (userAgent) await c.send('Emulation.setUserAgentOverride', { userAgent });
      return {
        errors,
        pending: () => [...inflight.values()],
        send: (method, params) => c.send(method, params),
        async shot(file) {
          const r = await c.send('Page.captureScreenshot', { format: 'png' });
          if (r.error) throw new Error(r.error.message);
          fs.writeFileSync(file, Buffer.from(r.result.data, 'base64'));
        },
        go: (url) => c.send('Page.navigate', { url }),
        async eval(expression) {
          const r = await c.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
          if (r.error) throw new Error(r.error.message);
          if (r.result && r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.exception ? r.result.exceptionDetails.exception.description : r.result.exceptionDetails.text);
          return r.result && r.result.result ? r.result.result.value : undefined;
        },
        close: () => c.close(),
      };
    },
  };
}
