// Request host/origin guard and local-loopback check.
// The agent can write files and run commands, so the API must only answer this app's own page:
//   - Host must be an allowed host (blocks DNS-rebinding pages from reading the API)
//   - writes must come from an allowed origin with a JSON body (blocks cross-site form / no-cors POSTs)
// Dynamic hosts (added/revoked at runtime by server/tailnet-door.js) are kept separate from static hosts
// (127.0.0.1, localhost, [::1], CRUNCH_ALLOWED_HOSTS) so disabling Tailnet never removes static entries.

const LOOPBACK_IP = /^(::ffff:)?127\.|^::1$/;
const LOOPBACK_HOST = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const FORBIDDEN_HOST_CHARS = /[\s*@\\?#]/;
const VALID_IPV6_HOST = /^\[[0-9a-f:.]+\]$/;
const VALID_NAME_HOST = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/;

// True only for a request genuinely originating on this PC's loopback interface,
// with no Tailscale or reverse-proxy forwarding headers.
export function isLocalRequest(req) {
  const remote = String((req && req.socket && req.socket.remoteAddress) || '');
  if (!LOOPBACK_IP.test(remote)) return false;
  const h = (req && req.headers) || {};
  if (h['tailscale-user-login'] || h['tailscale-headers-info']) return false;
  if (['forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto'].some(name => Object.hasOwn(h, name))) return false;
  const host = String(h.host || '').toLowerCase();
  if (!LOOPBACK_HOST.test(host)) return false;
  return true;
}

function isValidPort(p) {
  if (!/^[1-9]\d{0,4}$/.test(p)) return false;
  const n = Number(p);
  return n >= 1 && n <= 65535;
}

function validPortString(port) {
  const s = String(port ?? '').trim();
  return isValidPort(s) ? String(Number(s)) : '';
}

// Parse a single allowed-host entry (bare host[:port] or http(s)://host[:port][/]).
// Rejects wildcards, credentials, whitespace, control chars, paths, and malformed hosts.
// Returns { host, hasPort } with lowercased host, or null if invalid.
function parseAllowedHost(input) {
  const str = String(input ?? '');
  if (!str || CONTROL_CHARS.test(str)) return null;
  const raw = str.trim();
  if (!raw || FORBIDDEN_HOST_CHARS.test(raw)) return null;

  const isUrl = raw.includes('://');
  let authority = raw;
  let parsedUrl = null;

  if (isUrl) {
    if (!/^https?:\/\//i.test(raw)) return null;
    const rest = raw.replace(/^https?:\/\//i, '');
    if (!rest) return null;
    const slash = rest.indexOf('/');
    // Allow no path or a single trailing slash only (reject /path, //, /.)
    if (slash !== -1 && slash !== rest.length - 1) return null;
    authority = slash === -1 ? rest : rest.slice(0, -1);
    if (!authority) return null;
    try {
      parsedUrl = new URL(raw);
    } catch {
      return null;
    }
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') return null;
    if (parsedUrl.username || parsedUrl.password || parsedUrl.search || parsedUrl.hash) return null;
    if (parsedUrl.pathname !== '/' && parsedUrl.pathname !== '') return null;
  } else {
    if (raw.includes('/')) return null;
  }

  let hasPort = false;
  let explicitPort = '';
  if (authority.startsWith('[')) {
    const close = authority.indexOf(']');
    if (close < 2) return null;
    const tail = authority.slice(close + 1);
    if (tail === '') {
      hasPort = false;
    } else if (/^:\d+$/.test(tail)) {
      explicitPort = tail.slice(1);
      if (!isValidPort(explicitPort)) return null;
      hasPort = true;
    } else {
      return null;
    }
  } else {
    if (authority.includes('[') || authority.includes(']')) return null;
    const firstColon = authority.indexOf(':');
    if (firstColon !== -1) {
      if (authority.indexOf(':', firstColon + 1) !== -1) return null;
      explicitPort = authority.slice(firstColon + 1);
      if (!firstColon || !isValidPort(explicitPort)) return null;
      hasPort = true;
    }
  }

  if (!parsedUrl) {
    try {
      parsedUrl = new URL(`http://${authority}`);
    } catch {
      return null;
    }
    if (parsedUrl.username || parsedUrl.password || parsedUrl.search || parsedUrl.hash) return null;
    if (parsedUrl.pathname !== '/' && parsedUrl.pathname !== '') return null;
  }

  const hostname = parsedUrl.hostname.toLowerCase();
  if (!hostname) return null;
  if (!(VALID_IPV6_HOST.test(hostname) || VALID_NAME_HOST.test(hostname))) return null;

  const host = isUrl ? parsedUrl.host.toLowerCase() : hasPort ? `${hostname}:${explicitPort}` : hostname;
  if (!host) return null;
  return { host, hasPort };
}

export function isLoopbackBindHost(host) {
  return ['127.0.0.1', 'localhost', '::1'].includes(String(host || '').trim().toLowerCase());
}

function sanitizeForLog(entry) {
  let s = String(entry ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  // Never echo credentials if a user accidentally put user:pass@host in CRUNCH_ALLOWED_HOSTS.
  if (s.includes('@')) s = s.replace(/([^/\s]*?)@/g, '<redacted>@');
  return s.length > 80 ? `${s.slice(0, 77)}...` : s;
}

function editDistance(a, b) {
  const m = a.length;
  const n = b.length;
  const dp = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= n; j++) {
      const tmp = dp[j];
      dp[j] = a[i - 1] === b[j - 1] ? prev : 1 + Math.min(prev, dp[j], dp[j - 1]);
      prev = tmp;
    }
  }
  return dp[n];
}

// Startup warnings for common LAN / CRUNCH_ALLOWED_HOSTS configuration mistakes.
export function lanStartupWarnings({ host, port, allowedHostsEnv = '', invalidHosts = [], env = {} } = {}) {
  const warnings = [];
  if (Array.isArray(invalidHosts) && invalidHosts.length > 0) {
    const shown = invalidHosts.map(sanitizeForLog).filter(Boolean).join(', ');
    warnings.push(
      `CRUNCH_ALLOWED_HOSTS ignored invalid entry (${shown}) — wildcards (*), CIDR (e.g. /24), and paths are not allowed; use the server's own IP or hostname (e.g. 192.168.1.10:${port || 3939})`,
    );
  }
  if (isLoopbackBindHost(host) && String(allowedHostsEnv || '').trim()) {
    warnings.push(
      `LAN      : CRUNCH_ALLOWED_HOSTS is set, but HOST is ${host} (loopback only) — to connect from another machine, also set HOST=0.0.0.0 (or CRUNCH_HOST=0.0.0.0)`,
    );
  }
  const target = 'CRUNCH_ALLOWED_HOSTS';
  for (const k of Object.keys(env || {})) {
    if (!k.startsWith('CRUNCH_') || k === target || !env[k]) continue;
    if (Math.abs(k.length - target.length) <= 3 && editDistance(k, target) <= 3) {
      warnings.push(`env      : unknown variable ${k} — did you mean ${target}?`);
    }
  }
  return warnings;
}

export class RequestGuard {
  constructor({ port, extraHosts = [] } = {}) {
    const listenPort = validPortString(port);
    this.staticHosts = new Set([
      `127.0.0.1:${port}`,
      `localhost:${port}`,
      `[::1]:${port}`,
    ]);
    this.invalidHosts = [];
    for (const h of extraHosts) {
      const str = String(h ?? '');
      const raw = str.trim();
      if (!raw) {
        if (CONTROL_CHARS.test(str)) this.invalidHosts.push(JSON.stringify(str));
        continue;
      }
      const parsed = parseAllowedHost(h);
      if (!parsed) {
        this.invalidHosts.push(raw);
        continue;
      }
      this.staticHosts.add(parsed.host);
      if (!parsed.hasPort && listenPort) this.staticHosts.add(`${parsed.host}:${listenPort}`);
    }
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
      const parsed = parseAllowedHost(h);
      if (parsed) this.dynamicHosts.add(parsed.host);
    }
    this._sync();
  }

  clearDynamic() {
    this.setDynamic([]);
  }

  // Returns null if allowed, or [status, message] if blocked.
  check(req) {
    const host = String(req.headers.host || '').toLowerCase();
    if (!this.allowedHosts.has(host)) {
      const hint = host ? `CRUNCH_ALLOWED_HOSTS=${host}` : 'CRUNCH_ALLOWED_HOSTS=<server-ip-or-host>';
      return [421, `unexpected Host "${host}" (set ${hint} — use the server's own address opened in the browser, not the client IP)`];
    }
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
