// Request host/origin guard and local-loopback check.
// The agent can write files and run commands, so the API must only answer this app's own page:
//   - Host must be an allowed host (blocks DNS-rebinding pages from reading the API)
//   - writes must come from an allowed origin with a JSON body (blocks cross-site form / no-cors POSTs)
// Dynamic hosts (added/revoked at runtime by server/tailnet-door.js) are kept separate from static hosts
// (127.0.0.1, localhost, [::1], CRUNCH_ALLOWED_HOSTS) so disabling Tailnet never removes static entries.

const LOOPBACK_IP = /^(::ffff:)?127\.|^::1$/;
const LOOPBACK_HOST = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i;

// True only for a request genuinely originating on this PC's loopback interface,
// with no Tailscale or reverse-proxy forwarding headers.
export function isLocalRequest(req) {
  const remote = String((req && req.socket && req.socket.remoteAddress) || '');
  if (!LOOPBACK_IP.test(remote)) return false;
  const h = (req && req.headers) || {};
  if (h['tailscale-user-login'] || h['tailscale-headers-info']) return false;
  if (String(h['x-forwarded-for'] || '').trim()) return false;
  const host = String(h.host || '').toLowerCase();
  if (!LOOPBACK_HOST.test(host)) return false;
  return true;
}

const norm = (h) => String(h || '').trim().toLowerCase();

export class RequestGuard {
  constructor({ port, extraHosts = [] } = {}) {
    this.staticHosts = new Set([
      `127.0.0.1:${port}`,
      `localhost:${port}`,
      `[::1]:${port}`,
      ...extraHosts.map(norm).filter(Boolean),
    ]);
    this.dynamicHosts = new Set();
    // Kept as a live Set reference (shared with server/signin.js sctx.allowedHosts).
    this.allowedHosts = new Set(this.staticHosts);
  }

  _sync() {
    this.allowedHosts.clear();
    for (const h of this.staticHosts) this.allowedHosts.add(h);
    for (const h of this.dynamicHosts) this.allowedHosts.add(h);
  }

  setDynamic(hosts = []) {
    this.dynamicHosts.clear();
    for (const h of hosts) {
      const v = norm(h);
      if (v) this.dynamicHosts.add(v);
    }
    this._sync();
  }

  clearDynamic() {
    this.setDynamic([]);
  }

  // Returns null if allowed, or [status, message] if blocked.
  check(req) {
    const host = String(req.headers.host || '').toLowerCase();
    if (!this.allowedHosts.has(host)) return [421, `unexpected Host "${host}" (set CRUNCH_ALLOWED_HOSTS to allow it)`];
    if (req.method === 'GET' || req.method === 'HEAD') return null;
    const origin = req.headers.origin;
    if (origin && origin !== 'null') {
      let oh = '';
      try {
        oh = new URL(origin).host.toLowerCase();
      } catch {
        oh = '';
      }
      if (!this.allowedHosts.has(oh)) return [403, 'cross-origin request refused'];
    } else if (origin === 'null') return [403, 'opaque-origin request refused'];
    // Only POST can be sent cross-site without a CORS preflight (forms, no-cors fetch), and never as JSON.
    if (req.method === 'POST' && !/^application\/json\b/i.test(String(req.headers['content-type'] || ''))) {
      return [415, 'send JSON (Content-Type: application/json)'];
    }
    return null;
  }
}
