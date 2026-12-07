// Who may come in over Tailscale: only the Tailscale account that owns this machine (or the logins in
// CRUNCH_TAILNET_USERS). Two ways a tailnet request arrives:
//   - through `tailscale serve` (npm run tailnet, HTTPS): it reaches us from 127.0.0.1 with the
//     Tailscale-User-Login header, which Tailscale sets itself and strips from what the client sent
//   - straight to this machine's Tailscale address (npm run tailnet without HTTPS, HOST=100.x.y.z): no
//     header to trust, so `tailscale whois <ip>` says who it is
// Everything else is untouched: 127.0.0.1 is this machine, other hosts are the request guard's business.
// The logins are only compared here; they are never sent anywhere.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const TAILNET_IP = /^(::ffff:)?100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}$/; // 100.64.0.0/10 (CGNAT, Tailscale)
const LOOPBACK = /^(::ffff:)?127\.|^::1$/;

// (also used by CrunchServer's doors: server/crunch-server/listen.js)
export function tailscaleBin() {
  const c = [process.env.TAILSCALE_BIN, process.platform === 'win32' ? path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Tailscale', 'tailscale.exe') : null, process.platform === 'darwin' ? '/Applications/Tailscale.app/Contents/MacOS/Tailscale' : null].filter(Boolean);
  return c.find((f) => fs.existsSync(f)) || 'tailscale';
}

const run = (args) =>
  new Promise((resolve) => {
    execFile(tailscaleBin(), args, { windowsHide: true, timeout: 8000, maxBuffer: 4 * 1024 * 1024 }, (err, out) => resolve(err ? null : out));
  });

export class TailnetGate {
  // users: logins allowed in (default: the machine owner's); lookup(args) runs the tailscale CLI (tests stub it)
  constructor({ users = '', lookup = run } = {}) {
    this.fixed = String(users || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
    this.lookup = lookup;
    this.owner = null; // a promise of the owner's login
    this.whois = new Map(); // ip → { login, at }
  }

  async allowed() {
    if (this.fixed.length) return this.fixed;
    if (!this.owner) {
      this.owner = this.lookup(['status', '--json']).then((out) => {
        try {
          const st = JSON.parse(out);
          const me = st.Self && st.User && st.User[String(st.Self.UserID)];
          return me && me.LoginName ? String(me.LoginName).toLowerCase() : null;
        } catch {
          return null;
        }
      });
    }
    const o = await this.owner;
    if (!o) this.owner = null; // try again next time (Tailscale may have been starting)
    return o ? [o] : [];
  }

  async loginOf(ip) {
    const hit = this.whois.get(ip);
    if (hit && Date.now() - hit.at < 5 * 60 * 1000) return hit.login;
    const out = await this.lookup(['whois', '--json', ip.replace(/^::ffff:/, '')]);
    let login = null;
    try {
      const w = JSON.parse(out);
      login = w && w.UserProfile && w.UserProfile.LoginName ? String(w.UserProfile.LoginName).toLowerCase() : null;
    } catch {
      login = null;
    }
    this.whois.set(ip, { login, at: Date.now() });
    return login;
  }

  // null: let it through; otherwise [status, message]
  async check(req) {
    const remote = String(req.socket.remoteAddress || '');
    const header = req.headers['tailscale-user-login'];
    let login = null;
    if (LOOPBACK.test(remote)) {
      // through tailscale serve: its Host, its headers, or a tailnet address it forwarded for. A device with no
      // user (a tagged node) comes without a login and is not let in on that account.
      const host = String(req.headers.host || '');
      const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
      const viaServe = header || req.headers['tailscale-headers-info'] || /\.ts\.net(:\d+)?$/i.test(host) || TAILNET_IP.test(fwd);
      if (!viaServe) return null; // this machine itself
      login = header ? String(header).toLowerCase() : null;
    } else if (TAILNET_IP.test(remote)) {
      login = await this.loginOf(remote);
    } else return null;
    const ok = await this.allowed();
    if (!ok.length) return [503, 'cannot tell who owns this machine on Tailscale (is Tailscale running?)'];
    if (login && ok.includes(login)) return null;
    return [403, 'this Crunch Code belongs to another Tailscale user'];
  }
}
