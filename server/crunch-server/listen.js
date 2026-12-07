// CrunchServer's doors (docs/internal/crunch-server.md 6): where outside AI partners come in. Never the page's port.
//   name door: an http server on 127.0.0.1:<port> (3950), opened to the tailnet by `tailscale serve --bg --https=8443
//              <port>` → https://<this PC>.<tailnet>.ts.net:8443 (MagicDNS + the tailnet's HTTPS certificates)
//   IP door:   an http server on this PC's Tailscale address only → http://100.x.y.z:<port>, for a partner that cannot
//              look names up (a Codex Cloud environment has no MagicDNS)
// Both: tailnet only (api.js deviceOf refuses anything else), never `tailscale funnel`, never the LAN. Each door can be
// switched off (registry doors). No Tailscale on this PC (or it is not running): no door at all, and the partners'
// models say so (host.js notReady: noTailscale). No partner, or CrunchServer off: no door either.
// A `tailscale serve` entry on :8443 that proxies somewhere else is left alone (note: nameTaken). The entry this
// added is taken away again when the doors close, except at a restart (the new server opens the same one).
// Tests: CRUNCH_SERVER_LISTEN=127.0.0.1:<port> opens one name door there, with no Tailscale at all (3939 refused);
// run(args) (the tailscale CLI) can be replaced.
import http from 'node:http';
import { execFile, execFileSync } from 'node:child_process';
import { tailscaleBin } from '../tailnet.js';

export const NAME_PORT = 8443;
const LOOPBACK = '127.0.0.1';

const runTailscale = (args) =>
  new Promise((resolve) => {
    execFile(tailscaleBin(), args, { windowsHide: true, timeout: 10000, maxBuffer: 4 * 1024 * 1024 }, (err, out) => resolve(err ? { error: String(err.message || err).split('\n')[0] } : { out: String(out || '') }));
  });
const json = (r) => {
  try {
    return r && r.out ? JSON.parse(r.out) : null;
  } catch {
    return null;
  }
};

export class Doors {
  // handler(req, res, door): api.js; testListen: CRUNCH_SERVER_LISTEN; mainPort: the page's port (never a door's)
  constructor({ host, handler, run = runTailscale, testListen = '', mainPort = 3939, log = (s) => console.log(s) }) {
    Object.assign(this, { host, handler, run, testListen, mainPort, log });
    this.servers = { name: null, ip: null };
    this.sockets = new Set();
    this.served = false; // the `tailscale serve` entry is ours
    this.state = { tailscale: null, name: null, ip: null, note: '', test: !!testListen };
    this.busy = Promise.resolve();
  }

  up() {
    return !!(this.servers.name || this.servers.ip);
  }

  // → { found, running, ip, dns, https }
  async tailscale() {
    const st = json(await this.run(['status', '--json']));
    if (!st) return { found: false };
    const self = st.Self || {};
    const dns = String(self.DNSName || '').replace(/\.$/, '');
    const ip = (self.TailscaleIPs || []).find((a) => /^\d+\.\d+\.\d+\.\d+$/.test(a)) || null;
    return { found: true, running: st.BackendState === 'Running', ip, dns, https: !!dns && (st.CertDomains || []).includes(dns) };
  }

  // a device's name on the tailnet (the page shows where a partner comes from), or null
  async whois(ip) {
    const w = json(await this.run(['whois', '--json', ip]));
    const n = w && w.Node;
    return n ? String(n.ComputedName || n.Name || '').replace(/\.$/, '') || null : null;
  }

  listen(door, address, port) {
    return new Promise((resolve, reject) => {
      const srv = http.createServer((req, res) => this.handler(req, res, door));
      srv.on('connection', (s) => {
        this.sockets.add(s);
        s.on('close', () => this.sockets.delete(s));
      });
      srv.once('error', reject);
      srv.listen(port, address, () => {
        srv.removeListener('error', reject);
        srv.on('error', (err) => this.log(`  ! CrunchServer door (${door}): ${err.message}`));
        this.servers[door] = srv;
        resolve(srv);
      });
    });
  }

  // (re)open the doors as the settings say. One at a time
  start() {
    this.busy = this.busy.then(() => this.open()).catch((err) => {
      this.state.note = 'failed';
      this.log(`  ! CrunchServer: ${err.message}`);
    });
    return this.busy;
  }

  async open() {
    await this.closeServers();
    // the serve entry this added before: kept only when the name door opens again (else taken away at the end)
    const hadServe = this.served;
    this.served = false;
    try {
      await this.openDoors();
    } finally {
      if (hadServe && !this.served) await this.run(['serve', `--https=${NAME_PORT}`, 'off']);
    }
  }

  async openDoors() {
    const reg = this.host.registry;
    this.state = { tailscale: null, name: null, ip: null, note: '', test: !!this.testListen };
    if (this.testListen) {
      const m = /^([\d.]+|localhost):(\d+)$/.exec(this.testListen);
      if (!m || Number(m[2]) === this.mainPort || Number(m[2]) === 3939) throw new Error(`CRUNCH_SERVER_LISTEN must be 127.0.0.1:<port> (not ${this.mainPort} or 3939)`);
      await this.listen('name', m[1], Number(m[2]));
      this.state.name = { url: `http://${m[1]}:${m[2]}`, open: true };
      return;
    }
    if (!reg.on || !reg.ids().length) return;
    const ts = await this.tailscale();
    this.state.tailscale = ts;
    if (!ts.found || !ts.running) return;
    const port = reg.port;
    if (reg.doors.name && ts.https) await this.openName(ts, port);
    if (reg.doors.ip && ts.ip) {
      try {
        await this.listen('ip', ts.ip, port);
        this.state.ip = { url: `http://${ts.ip}:${port}`, open: true };
      } catch (err) {
        this.state.ip = { url: `http://${ts.ip}:${port}`, open: false, error: err.code || err.message };
      }
    }
  }

  async openName(ts, port) {
    const key = `${ts.dns}:${NAME_PORT}`;
    const sv = json(await this.run(['serve', 'status', '--json'])) || {};
    const web = (sv.Web || {})[key];
    const proxy = web && web.Handlers && web.Handlers['/'] && web.Handlers['/'].Proxy;
    if (proxy && !new RegExp(`^https?://(127\\.0\\.0\\.1|localhost):${port}/?$`).test(proxy)) {
      this.state.note = 'nameTaken';
      this.state.name = { url: `https://${key}`, open: false, error: 'nameTaken' };
      return;
    }
    try {
      await this.listen('name', LOOPBACK, port);
    } catch (err) {
      this.state.name = { url: `https://${key}`, open: false, error: err.code || err.message };
      return;
    }
    const r = await this.run(['serve', '--bg', `--https=${NAME_PORT}`, String(port)]);
    if (r.error) {
      await this.closeServer('name');
      this.state.name = { url: `https://${key}`, open: false, error: 'serveFailed' };
      return;
    }
    this.served = true;
    this.state.name = { url: `https://${key}`, open: true };
  }

  closeServer(door) {
    const srv = this.servers[door];
    this.servers[door] = null;
    if (!srv) return Promise.resolve();
    // (the open connections were ended first: closeServers)
    return new Promise((resolve) => srv.close(() => resolve()));
  }

  async closeServers() {
    for (const s of this.sockets) s.destroy();
    await Promise.all([this.closeServer('name'), this.closeServer('ip')]);
  }

  // close the doors. keepServe: a restart (the new server opens the same entry); else the entry this added goes
  async close({ keepServe = false } = {}) {
    await this.closeServers();
    if (this.served && !keepServe) {
      this.served = false;
      await this.run(['serve', `--https=${NAME_PORT}`, 'off']);
    }
  }

  // at Ctrl+C (the process ends right after): the same, with no waiting on the event loop
  closeNow() {
    for (const s of this.sockets) s.destroy();
    for (const door of ['name', 'ip']) if (this.servers[door]) this.servers[door].close();
    if (this.served && !this.testListen) {
      this.served = false;
      try {
        execFileSync(tailscaleBin(), ['serve', `--https=${NAME_PORT}`, 'off'], { windowsHide: true, timeout: 5000, stdio: 'ignore' });
      } catch {
        /* the entry stays; tailscale serve status shows it */
      }
    }
  }

  view() {
    const ts = this.state.tailscale;
    return {
      test: this.state.test,
      tailscale: this.state.test ? null : ts ? { found: !!ts.found, running: !!ts.running, https: !!ts.https } : null,
      name: this.state.name,
      ip: this.state.ip,
      note: this.state.note,
      open: this.up(),
    };
  }
}
