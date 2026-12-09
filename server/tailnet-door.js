// On-demand Tailnet connection toggle (for desktop / already-running Crunch Code servers):
//   - HTTPS mode (preferred): when Tailscale is running with MagicDNS + HTTPS certificates enabled,
//     keeps the main server on 127.0.0.1 and runs `tailscale serve --bg <PORT>` (never `tailscale funnel`).
//     If `<dns>:443` already proxies elsewhere, refuses with `serveConflict` without touching it.
//   - Tailnet-IP HTTP fallback: when Tailscale is running without HTTPS certificates, opens a secondary
//     http.Server bound ONLY to this machine's Tailscale IPv4 (`100.x.y.z:<PORT>`) sharing the main
//     request and upgrade handlers (or reuses the main server cleanly when already bound to `ip4` or `0.0.0.0`).
//   - Never binds 0.0.0.0 or LAN. Always uses execFile (never shell). Dynamically updates RequestGuard's
//     allowedHosts and revokes them on disable / shutdown. Removes `tailscale serve --https=443 off` ONLY
//     when this instance created it (`serveOurs`).
import http from 'node:http';
import { execFile, execFileSync } from 'node:child_process';
import { tailscaleBin } from './tailnet.js';
import { makeQR, qrToSvg } from './qr.js';

const runTailscale = (args) =>
  new Promise((resolve) => {
    execFile(tailscaleBin(), args, { windowsHide: true, timeout: 10000, maxBuffer: 4 * 1024 * 1024 }, (err, out, stderr) => {
      if (err) {
        resolve({
          error: String(stderr || err.message || err).trim().split('\n')[0],
          code: err.code || '',
          out: String(out || ''),
        });
      } else {
        resolve({ out: String(out || '') });
      }
    });
  });

const runTailscaleSync = (args) => {
  try {
    execFileSync(tailscaleBin(), args, { windowsHide: true, timeout: 5000, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};

function parseJson(r) {
  if (!r || !r.out) return null;
  try {
    return JSON.parse(r.out);
  } catch {
    return null;
  }
}

function proxyMatchesPort(proxy, port) {
  return new RegExp(`^https?://(127\\.0\\.0\\.1|localhost):${Number(port)}/?$`).test(String(proxy || ''));
}

// In-memory stub runner for isolated tests when CRUNCH_TEST_HOOKS=1 and CRUNCH_TEST_TAILNET_STUB is set.
export function createStubTailscaleRunner(spec, port) {
  const mode = String(spec || '').trim();
  const dns = 'crunch-pc.tail1234.ts.net';
  let serveTarget = mode === 'https-external' ? `http://127.0.0.1:${port}` : mode === 'conflict' ? 'http://127.0.0.1:8080' : '';
  const calls = [];
  const run = async (args) => {
    calls.push(args.join(' '));
    if (mode === 'missing') return { error: 'spawn tailscale ENOENT', code: 'ENOENT' };
    if (args[0] === 'status') {
      if (mode === 'stopped') return { out: JSON.stringify({ BackendState: 'Stopped', Self: null }) };
      if (mode === 'ip') {
        return { out: JSON.stringify({ BackendState: 'Running', Self: { DNSName: `${dns}.`, TailscaleIPs: ['127.0.0.2', 'fd7a::1'] }, CertDomains: [] }) };
      }
      return { out: JSON.stringify({ BackendState: 'Running', Self: { DNSName: `${dns}.`, TailscaleIPs: ['100.64.0.10', 'fd7a::1'] }, CertDomains: [dns] }) };
    }
    if (args[0] === 'serve' && args[1] === 'status') {
      const web = serveTarget ? { [`${dns}:443`]: { Handlers: { '/': { Proxy: serveTarget } } } } : {};
      return { out: JSON.stringify({ Web: web }) };
    }
    if (args[0] === 'serve' && args[1] === '--bg') {
      serveTarget = `http://127.0.0.1:${args[2]}`;
      return { out: '' };
    }
    if (args[0] === 'serve' && args.includes('off')) {
      serveTarget = '';
      return { out: '' };
    }
    return { out: '' };
  };
  return { run, runSync: () => true, calls };
}

export class TailnetDoor {
  constructor({
    port,
    host = '127.0.0.1',
    requestHandler = null,
    upgradeHandler = null,
    hostGuard = null,
    run = runTailscale,
    runSync = runTailscaleSync,
    createServer = (h) => http.createServer(h),
    disabled = false,
    log = (s) => console.log(s),
    onChange = null,
  }) {
    Object.assign(this, { port: Number(port), host: String(host || '127.0.0.1'), requestHandler, upgradeHandler, hostGuard, run, runSync, createServer, disabled: !!disabled, log, onChange });
    this.active = false;
    this.mode = null; // 'https' | 'ip' | null
    this.url = '';
    this.dns = '';
    this.ip = null;
    this.serveOurs = false;
    this.ipReused = false;
    this.ipServer = null;
    this.sockets = new Set();
    this.qrCache = new Map();
    this.busy = Promise.resolve();
  }

  enqueue(fn) {
    const p = this.busy.then(fn, fn);
    this.busy = p.catch(() => {});
    return p;
  }

  setHosts(hosts) {
    if (this.hostGuard && typeof this.hostGuard.setDynamic === 'function') this.hostGuard.setDynamic(hosts);
  }

  qrFor(url) {
    if (!url) return '';
    if (!this.qrCache.has(url)) {
      const svg = qrToSvg(makeQR(url, 'M'), 4);
      if (this.qrCache.size > 16) this.qrCache.clear();
      this.qrCache.set(url, svg);
    }
    return this.qrCache.get(url);
  }

  notify(view) {
    if (typeof this.onChange === 'function') {
      try {
        this.onChange(view);
      } catch {
        /* listener failure should not break toggle */
      }
    }
  }

  async inspect() {
    if (this.disabled) return { found: false, running: false, dns: '', ip: null, https: false, disabled: true };
    const r = await this.run(['status', '--json']);
    const st = parseJson(r);
    if (st && typeof st === 'object') {
      const self = st.Self || null;
      const running = st.BackendState === 'Running' && !!self;
      const dns = self ? String(self.DNSName || '').replace(/\.$/, '') : '';
      const ip = self ? (self.TailscaleIPs || []).find((a) => /^\d+\.\d+\.\d+\.\d+$/.test(a)) || null : null;
      const https = running && !!dns && Array.isArray(st.CertDomains) && st.CertDomains.includes(dns);
      return { found: true, running, dns, ip, https };
    }
    if (!r || r.code === 'ENOENT' || /enoent|not found|not recognized/i.test(String(r.error || ''))) {
      return { found: false, running: false, dns: '', ip: null, https: false };
    }
    return { found: true, running: false, dns: '', ip: null, https: false, error: r.error || '' };
  }

  async serveProxy(dns) {
    if (!dns) return '';
    const sv = parseJson(await this.run(['serve', 'status', '--json'])) || {};
    const web = (sv.Web || {})[`${dns}:443`];
    return (web && web.Handlers && web.Handlers['/'] && web.Handlers['/'].Proxy) || '';
  }

  tsPublic(ts) {
    return { found: !!ts.found, running: !!ts.running, https: !!ts.https };
  }

  openIpServer(address) {
    return new Promise((resolve, reject) => {
      const srv = this.createServer(this.requestHandler);
      if (this.upgradeHandler) srv.on('upgrade', this.upgradeHandler);
      srv.on('connection', (s) => {
        this.sockets.add(s);
        s.on('close', () => this.sockets.delete(s));
      });
      srv.once('error', reject);
      srv.listen(this.port, address, () => {
        srv.removeListener('error', reject);
        srv.on('error', (err) => this.log(`  ! tailnet IP listener: ${err.message}`));
        this.ipServer = srv;
        resolve(srv);
      });
    });
  }

  closeIpServer() {
    const srv = this.ipServer;
    this.ipServer = null;
    for (const s of this.sockets) s.destroy();
    this.sockets.clear();
    if (!srv) return Promise.resolve();
    return new Promise((resolve) => srv.close(() => resolve()));
  }

  async _statusInner() {
    const ts = await this.inspect();
    const tailscale = this.tsPublic(ts);

    // Check active state managed by this instance.
    if (this.active) {
      if (this.mode === 'https') {
        if (ts.running && ts.dns) {
          const proxy = await this.serveProxy(ts.dns);
          if (proxy && proxyMatchesPort(proxy, this.port)) {
            const url = `https://${ts.dns}/`;
            this.dns = ts.dns;
            this.ip = ts.ip;
            this.url = url;
            return { open: true, mode: 'https', url, dns: ts.dns, ip: ts.ip, qrSvg: this.qrFor(url), httpsHint: false, external: !this.serveOurs, tailscale };
          }
        }
        // Externally stopped or cleared.
        this.active = false;
        this.mode = null;
        this.url = '';
        this.serveOurs = false;
        this.setHosts([]);
      } else if (this.mode === 'ip') {
        if (ts.running && (this.ipServer || this.ipReused)) {
          return { open: true, mode: 'ip', url: this.url, dns: ts.dns, ip: this.ip, qrSvg: this.qrFor(this.url), httpsHint: true, external: this.host === this.ip, tailscale };
        }
        await this.closeIpServer();
        this.active = false;
        this.mode = null;
        this.url = '';
        this.ipReused = false;
        this.setHosts([]);
      }
    }

    // Detect an already-open external Tailnet setup (e.g. `npm run tailnet` or kept across self-restart).
    let conflictProxy = null;
    if (ts.running && ts.https && ts.dns) {
      const proxy = await this.serveProxy(ts.dns);
      if (proxy && proxyMatchesPort(proxy, this.port)) {
        const url = `https://${ts.dns}/`;
        return { open: true, mode: 'https', url, dns: ts.dns, ip: ts.ip, qrSvg: this.qrFor(url), httpsHint: false, external: true, tailscale };
      }
      if (proxy) conflictProxy = proxy;
    }
    if (ts.running && ts.ip && this.host === ts.ip) {
      const url = `http://${ts.ip}:${this.port}/`;
      return { open: true, mode: 'ip', url, dns: ts.dns, ip: ts.ip, qrSvg: this.qrFor(url), httpsHint: true, external: true, tailscale };
    }

    return {
      open: false,
      mode: null,
      url: '',
      dns: ts.dns || '',
      ip: ts.ip || null,
      qrSvg: '',
      httpsHint: false,
      external: false,
      tailscale,
      ...(conflictProxy ? { conflictProxy } : {}),
    };
  }

  status() {
    return this.enqueue(() => this._statusInner());
  }

  enable() {
    return this.enqueue(async () => {
      const ts = await this.inspect();
      const tailscale = this.tsPublic(ts);
      const base = { open: false, mode: null, url: '', dns: ts.dns || '', ip: ts.ip || null, qrSvg: '', httpsHint: false, external: false, tailscale };

      if (!ts.found) return { ok: false, errorCode: 'notFound', ...base };
      if (!ts.running) return { ok: false, errorCode: 'notRunning', ...base };

      // Preferred mode: HTTPS via `tailscale serve --bg <PORT>`.
      if (ts.https && ts.dns) {
        const proxy = await this.serveProxy(ts.dns);
        if (proxy && !proxyMatchesPort(proxy, this.port)) {
          return { ok: false, errorCode: 'serveConflict', conflictProxy: proxy, ...base };
        }
        if (!proxy) {
          const r = await this.run(['serve', '--bg', String(this.port)]);
          if (r && r.error) {
            return { ok: false, errorCode: 'serveFailed', errorDetail: r.error, ...base };
          }
          this.serveOurs = true;
        }
        if (this.ipServer) await this.closeIpServer();
        const url = `https://${ts.dns}/`;
        this.active = true;
        this.mode = 'https';
        this.dns = ts.dns;
        this.ip = ts.ip;
        this.url = url;
        this.ipReused = false;
        this.setHosts([ts.dns, `${ts.dns}:443`]);
        const view = { ok: true, open: true, mode: 'https', url, dns: ts.dns, ip: ts.ip, qrSvg: this.qrFor(url), httpsHint: false, external: !this.serveOurs, tailscale };
        this.notify(view);
        return view;
      }

      // Fallback mode: HTTP bound strictly to the Tailscale IPv4 address.
      if (!ts.ip) return { ok: false, errorCode: 'noIp', ...base };
      const mainCovers = this.host === ts.ip || this.host === '0.0.0.0' || this.host === '::';
      if (!mainCovers) {
        if (this.ipServer && this.ip !== ts.ip) await this.closeIpServer();
        if (!this.ipServer) {
          try {
            await this.openIpServer(ts.ip);
          } catch (err) {
            return { ok: false, errorCode: 'listenFailed', errorDetail: err.code || err.message, ...base };
          }
        }
      }
      const url = `http://${ts.ip}:${this.port}/`;
      this.active = true;
      this.mode = 'ip';
      this.dns = ts.dns;
      this.ip = ts.ip;
      this.url = url;
      this.ipReused = mainCovers;
      this.setHosts([`${ts.ip}:${this.port}`]);
      const view = { ok: true, open: true, mode: 'ip', url, dns: ts.dns, ip: ts.ip, qrSvg: this.qrFor(url), httpsHint: true, external: this.host === ts.ip, tailscale };
      this.notify(view);
      return view;
    });
  }

  disable() {
    return this.enqueue(async () => {
      let serveOffError = '';
      if (this.serveOurs) {
        this.serveOurs = false;
        const r = await this.run(['serve', '--https=443', 'off']);
        if (r && r.error) serveOffError = r.error;
      }
      await this.closeIpServer();
      this.active = false;
      this.mode = null;
      this.url = '';
      this.ipReused = false;
      this.setHosts([]);
      const view = await this._statusInner();
      this.notify(view);
      return { ok: !serveOffError, ...view, ...(serveOffError ? { errorCode: 'serveOffFailed', errorDetail: serveOffError } : {}) };
    });
  }

  // Graceful cleanup. keepServe=true during self-restart so the new process inherits the serve entry.
  close({ keepServe = false } = {}) {
    return this.enqueue(async () => {
      await this.closeIpServer();
      this.setHosts([]);
      this.active = false;
      this.mode = null;
      this.url = '';
      this.ipReused = false;
      if (this.serveOurs && !keepServe) {
        this.serveOurs = false;
        await this.run(['serve', '--https=443', 'off']);
      }
    });
  }

  // Synchronous cleanup on SIGINT/SIGTERM/supervisor quit.
  closeNow() {
    for (const s of this.sockets) s.destroy();
    this.sockets.clear();
    if (this.ipServer) {
      try {
        this.ipServer.close();
      } catch {
        /* shutting down */
      }
      this.ipServer = null;
    }
    this.setHosts([]);
    this.active = false;
    this.mode = null;
    this.url = '';
    this.ipReused = false;
    if (this.serveOurs && !this.disabled) {
      this.serveOurs = false;
      this.runSync(['serve', '--https=443', 'off']);
    }
  }
}
