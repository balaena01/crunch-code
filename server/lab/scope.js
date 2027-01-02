// LAB Scope Contract (docs/internal/lab-mode.md 3-6, 4-3): what one LAB run may touch, fixed before it starts.
//   normalizeScope(raw, { workspace, track })  → a clean contract, or throws LabError (err.lab.<code>)
//   freezeContract(contract, digests)           → the contract with the immutable files' SHA-256, deep-frozen
//   hashFiles(root, rels)                       → { rel: sha256 | null } (null: the file is not there)
//   tamperOf(root, contract)                    → { ok, changed: [rel] } (a file differs from the contract)
//   evalDigestOf(contract, digests)             → one SHA-256 over the immutable files, evaluator and scope rules
//   checkCommand(cmd)                           → null, or { code, why } (port 3939, the app's key files)
//   checkOrigin(url, { targetKind })            → null, or { code } (loopback for local_*, strict public for authorized_external)
//   isPrivateOrSpecialIp(ip)                    → true for loopback, RFC1918, CGNAT, link-local, metadata, IPv6 ULA/LL, etc.
//   checkWindowPattern(pattern)                 → null, or { code, detail } (D7: crunch-mouse window allowlist)
// local_repo / local_service stay local (127.0.0.1 / localhost / ::1). authorized_external is unlocked in Phase 3C
// ONLY when explicit Scope Contract approval, Allowlist Proxy DNS/private-IP blocking, and Lean 4 kernel v0.5.0+ align.
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import crypto from 'node:crypto';
import { KEY_NAMES } from '../keyfiles.js';
import { inDataFolder, keyShapeOf } from '../tools.js';

export const PROD_PORT = 3939;
export const TRACKS = ['audit', 'optimize'];
// hard caps of a contract's budgets (a request over them is refused, never cut down silently)
export const BUDGET_CAPS = { maxGenerations: 10, branchWidth: 5, maxTotalBranches: 60, timeLimitMin: 1440, stagnationLimit: 5 };
export const BUDGET_DEFAULTS = { maxGenerations: 3, branchWidth: 3, maxTotalBranches: 12, timeLimitMin: 0, stagnationLimit: 2 };
export const VALID_HTTP_METHODS = ['GET', 'HEAD', 'OPTIONS', 'POST', 'PUT', 'PATCH', 'DELETE', 'CONNECT'];
export const DEFAULT_HTTP_METHODS = ['GET', 'HEAD', 'OPTIONS'];
export const DESTRUCTIVE_HTTP_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE', 'CONNECT']);
export const DESTRUCTIVE_POLICIES = ['read_only', 'allow_mutating'];
export const RATE_LIMIT_DEFAULTS = { requestsPerMin: 60, maxBodyBytes: 1024 * 1024 };
export const RATE_LIMIT_CAPS = { requestsPerMin: 600, maxBodyBytes: 10 * 1024 * 1024 };
const WIN = process.platform === 'win32';
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const TARGET_KINDS = ['local_repo', 'local_service', 'authorized_external'];
const PORT_WORD = new RegExp(`(^|[^\\d])${PROD_PORT}(?!\\d)`);
const EXTRA_KEY_NAMES = /(?:^|[^\w.-])crunch-server\.json(?![\w-])/i;
const SELF_WINDOW_RE = /\bcrunch[\s_-]*code\b|crunchcode/i;
const CANONICAL_WIN_RE = /^(?:win|mac|macos|x11|way|wayland|native):([a-f0-9]{1,16}):(\d{1,10}):(\d{1,20})$/i;
const WIN_PREFIX_RE = /^(?:win|mac|macos|x11|way|wayland|native):/i;
const MAX_PATHS = 50;
const MAX_WINDOWS = 20;
const MAX_CMD = 2000;
const HASH_SKIP = new Set(['.git', 'node_modules']);
const HASH_MAX_FILES = 5000;
const CANON_IPV4_LABEL = /^(?:0|[1-9]\d{0,2})$/;
const NUMERIC_LIKE_LABEL = /^(?:0[xX][0-9a-fA-F]+|0[0-7]+|\d+)$/;
const DNS_HOSTNAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const BLOCKED_EXTERNAL_HOSTS = new Set(['localhost', 'metadata.google.internal', 'metadata.goog', 'instance-data']);
const BLOCKED_EXTERNAL_SUFFIXES = ['.localhost', '.local', '.internal', '.home.arpa'];

function isPrivateIpv4Octets(a, b, c) {
  if (a === 0) return true; // 0.0.0.0/8 unspecified / "this network"
  if (a === 10) return true; // 10.0.0.0/8 RFC 1918
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT / Tailscale
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata (169.254.169.254)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC 1918
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 IETF protocol assignments
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 TEST-NET-1 (RFC 5737)
  if (a === 192 && b === 88 && c === 99) return true; // 192.88.99.0/24 6to4 relay anycast
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC 1918
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmark
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 TEST-NET-2 (RFC 5737)
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 TEST-NET-3 (RFC 5737)
  if (a >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved/broadcast
  return false;
}

function parseIpv4Octets(ip) {
  const parts = String(ip || '').split('.');
  if (parts.length !== 4) return null;
  const nums = [];
  for (const p of parts) {
    if (!CANON_IPV4_LABEL.test(p)) return null;
    const n = Number(p);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    nums.push(n);
  }
  return nums;
}

function expandIpv6Words(raw) {
  const s = String(raw || '').trim().replace(/^\[|\]$/g, '');
  if (!s || s.includes('%')) return null; // zone-scoped addresses are always treated as non-public / rejected
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const parseSide = (side, allowIpv4Tail) => {
    if (!side) return [];
    const tokens = side.split(':');
    const out = [];
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (!tok) return null;
      if (tok.includes('.')) {
        if (!allowIpv4Tail || i !== tokens.length - 1) return null;
        const v4 = parseIpv4Octets(tok);
        if (!v4) return null;
        out.push((v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]);
      } else {
        if (!/^[0-9a-fA-F]{1,4}$/.test(tok)) return null;
        out.push(parseInt(tok, 16));
      }
    }
    return out;
  };
  if (halves.length === 1) {
    const words = parseSide(halves[0], true);
    return words && words.length === 8 ? words : null;
  }
  const left = parseSide(halves[0], false);
  const right = parseSide(halves[1], true);
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...Array(missing).fill(0), ...right];
}

// Fail-closed check: returns true if `rawIp` is loopback, RFC1918, CGNAT, link-local, metadata, IPv6 ULA/LL,
// IPv4-mapped private, NAT64/6to4 private, multicast, unspecified, or not a valid IP literal.
export function isPrivateOrSpecialIp(rawIp) {
  const s = String(rawIp || '').trim().replace(/^\[|\]$/g, '');
  if (!s) return true;
  if (net.isIPv4(s)) {
    const oct = parseIpv4Octets(s);
    if (!oct) return true;
    return isPrivateIpv4Octets(oct[0], oct[1], oct[2]);
  }
  if (net.isIPv6(s) || s.includes(':')) {
    const w = expandIpv6Words(s);
    if (!w) return true;
    // ::/96 (includes :: unspecified, ::1 loopback, and deprecated IPv4-compatible ::a.b.c.d)
    if (w[0] === 0 && w[1] === 0 && w[2] === 0 && w[3] === 0 && w[4] === 0 && w[5] === 0) return true;
    // ::ffff:0:0/96 IPv4-mapped IPv6
    if (w[0] === 0 && w[1] === 0 && w[2] === 0 && w[3] === 0 && w[4] === 0 && w[5] === 0xffff) {
      return isPrivateIpv4Octets(w[6] >> 8, w[6] & 0xff, w[7] >> 8);
    }
    // ::ffff:0:0:0/96 IPv4-translated
    if (w[0] === 0 && w[1] === 0 && w[2] === 0 && w[3] === 0 && w[4] === 0xffff && w[5] === 0) {
      return isPrivateIpv4Octets(w[6] >> 8, w[6] & 0xff, w[7] >> 8);
    }
    // 64:ff9b::/96 NAT64 well-known prefix
    if (w[0] === 0x0064 && w[1] === 0xff9b && w[2] === 0 && w[3] === 0 && w[4] === 0 && w[5] === 0) {
      return isPrivateIpv4Octets(w[6] >> 8, w[6] & 0xff, w[7] >> 8);
    }
    // 64:ff9b:1::/48 local-use NAT64
    if (w[0] === 0x0064 && w[1] === 0xff9b && w[2] === 0x0001) return true;
    // 100::/64 discard-only
    if (w[0] === 0x0100 && w[1] === 0 && w[2] === 0 && w[3] === 0) return true;
    // 2001:0000::/32 Teredo
    if (w[0] === 0x2001 && w[1] === 0) return true;
    // 2001:db8::/32 documentation (RFC 3849)
    if (w[0] === 0x2001 && w[1] === 0x0db8) return true;
    // 2002::/16 6to4 (embedded IPv4 in w[1..2])
    if (w[0] === 0x2002) {
      return isPrivateIpv4Octets(w[1] >> 8, w[1] & 0xff, w[2] >> 8);
    }
    // fc00::/7 Unique Local Address (ULA)
    if ((w[0] & 0xfe00) === 0xfc00) return true;
    // fe80::/10 link-local
    if ((w[0] & 0xffc0) === 0xfe80) return true;
    // fec0::/10 deprecated site-local
    if ((w[0] & 0xffc0) === 0xfec0) return true;
    // ff00::/8 multicast
    if ((w[0] & 0xff00) === 0xff00) return true;
    return false;
  }
  return true;
}

// Inspect the raw authority before WHATWG URL normalization so integer (2130706433), hex (0x7f000001),
// octal (0177.0.0.1), shorthand (127.1), backslash, and userinfo (@) spoofing are always rejected.
export function checkRawOriginSyntax(raw) {
  const s = String(raw || '').trim();
  if (!s || /[\s\x00-\x1f\x7f\\]/.test(s)) return { code: 'badOrigin' };
  const m = /^https?:\/\/([^/?#]+)/i.exec(s);
  if (!m) return { code: 'badOrigin' };
  const authority = m[1];
  if (!authority || authority.includes('@')) return { code: 'badOrigin' };
  let rawHost = authority;
  if (authority.startsWith('[')) {
    const close = authority.indexOf(']');
    if (close <= 1) return { code: 'badOrigin' };
    rawHost = authority.slice(0, close + 1);
    const rest = authority.slice(close + 1);
    if (rest && !/^:\d{1,5}$/.test(rest)) return { code: 'badOrigin' };
  } else {
    const idx = authority.lastIndexOf(':');
    if (idx >= 0) {
      if (authority.indexOf(':') !== idx) return { code: 'badOrigin' };
      const portStr = authority.slice(idx + 1);
      if (!/^\d{1,5}$/.test(portStr)) return { code: 'badOrigin' };
      rawHost = authority.slice(0, idx);
    }
    if (!rawHost) return { code: 'badOrigin' };
    const labels = rawHost.split('.');
    if (labels.some((l) => !l)) return { code: 'badOrigin' };
    if (labels.every((l) => NUMERIC_LIKE_LABEL.test(l))) {
      // Only canonical 4-octet decimal IPv4 (no leading zeros, no hex, no integer/shorthand forms) is valid.
      if (labels.length !== 4 || !labels.every((l) => CANON_IPV4_LABEL.test(l) && Number(l) <= 255)) {
        return { code: 'badOrigin' };
      }
    } else if (/^(?:0[xX][0-9a-fA-F]+|\d+)$/.test(labels[labels.length - 1])) {
      return { code: 'badOrigin' };
    }
  }
  return null;
}

export class LabError extends Error {
  // status: the HTTP status the routes answer with; key: err.lab.<code> (server/i18n.js)
  constructor(code, vars = {}, status = 400) {
    super(`LAB: ${code}${vars && vars.detail ? ` (${vars.detail})` : ''}`);
    this.code = code;
    this.key = `err.lab.${code}`;
    this.vars = vars;
    this.status = status;
  }
}

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const slash = (p) => String(p).replace(/\\/g, '/');

// a path relative to the work folder that stays inside it → 'a/b.js'; anything else → null
export function relInside(root, p) {
  const s = String(p || '').trim();
  if (!s || s.length > 500 || s.includes('\0')) return null;
  const abs = path.resolve(root, s);
  const rel = path.relative(root, abs);
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || rel.startsWith('../') || path.isAbsolute(rel)) return null;
  return slash(rel);
}

// a command an evaluator, a PoC or a branch may run: never the production server's port, never the app's key files
export function checkCommand(cmd) {
  const s = String(cmd || '');
  if (!s.trim()) return null;
  if (s.length > MAX_CMD) return { code: 'commandTooLong', why: 'the command is too long' };
  if (PORT_WORD.test(s)) return { code: 'prodPort', why: `port ${PROD_PORT} is the production server` };
  if (KEY_NAMES.test(s) || EXTRA_KEY_NAMES.test(s)) return { code: 'keyFile', why: "it names one of Crunch Code's key files" };
  return null;
}

// an origin a run may reach:
//   - local_repo / local_service (default): loopback only (127.0.0.1 / localhost / ::1), never port 3939, no credentials
//   - authorized_external: explicit public http(s):// origin only; refuses loopback, private/CGNAT/link-local/metadata/
//     IPv6 ULA/LL IPs, internal hostnames, port 3939, userinfo, and numeric/octal/hex/shorthand spoofed hosts
export function checkOrigin(origin, { targetKind = 'local_service' } = {}) {
  const rawErr = checkRawOriginSyntax(origin);
  if (rawErr) return rawErr;
  let u;
  try {
    u = new URL(String(origin || '').trim());
  } catch {
    return { code: 'badOrigin' };
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { code: 'badOrigin' };
  if (u.username || u.password) return { code: 'badOrigin' };
  const port = Number(u.port || (u.protocol === 'https:' ? 443 : 80));
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { code: 'badOrigin' };
  if (port === PROD_PORT) return { code: 'prodPort' };
  if (targetKind === 'authorized_external') {
    const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    if (!host) return { code: 'badOrigin' };
    if (BLOCKED_EXTERNAL_HOSTS.has(host) || BLOCKED_EXTERNAL_SUFFIXES.some((sfx) => host.endsWith(sfx))) {
      return { code: 'privateTarget' };
    }
    if (net.isIP(host)) {
      return isPrivateOrSpecialIp(host) ? { code: 'privateTarget' } : null;
    }
    if (!DNS_HOSTNAME_RE.test(host)) return { code: 'badOrigin' };
    return null;
  }
  if (!LOOPBACK.has(u.hostname)) return { code: 'externalNotYet' };
  return null;
}

// a window pattern allowed for crunch-mouse in a LAB run (D7: default OFF, never Crunch Code itself or port 3939)
export function checkWindowPattern(raw) {
  if (typeof raw !== 'string') return { code: 'badWindow', detail: 'window pattern must be a string' };
  const s = raw.trim();
  if (!s || s.length > 200) return { code: 'badWindow', detail: 'window pattern is empty or too long' };
  if (/[\x00-\x1f\x7f]/.test(s)) return { code: 'badWindow', detail: 'window pattern contains control characters' };
  if (/^[*?.\s:_-]+$/.test(s) || /^\.\*$/.test(s)) return { code: 'badWindow', detail: 'wildcard-only window pattern is not allowed' };
  if (PORT_WORD.test(s)) return { code: 'prodPort', detail: `port ${PROD_PORT} is the production server` };
  if (SELF_WINDOW_RE.test(s)) return { code: 'badWindow', detail: 'Crunch Code window cannot be included in allowedWindows' };
  const tagged = /^(title|app|process):(.*)$/i.exec(s);
  if (tagged) {
    const val = tagged[2].trim();
    if (!val || val.length < 3 || /^[*?.\s:_-]+$/.test(val) || /^\.\*$/.test(val)) return { code: 'badWindow', detail: `${tagged[1]} window pattern must be at least 3 characters` };
    if (PORT_WORD.test(val)) return { code: 'prodPort', detail: `port ${PROD_PORT} is the production server` };
    if (SELF_WINDOW_RE.test(val)) return { code: 'badWindow', detail: 'Crunch Code window cannot be included in allowedWindows' };
    return null;
  }
  if (WIN_PREFIX_RE.test(s)) {
    const m = CANONICAL_WIN_RE.exec(s);
    if (!m) return { code: 'badWindow', detail: 'invalid canonical window_id format' };
    if (Number(m[2]) === process.pid) return { code: 'badWindow', detail: 'Crunch Code process window cannot be allowed' };
    return null;
  }
  if (s.length < 3) return { code: 'badWindow', detail: 'window pattern must be at least 3 characters' };
  return null;
}

function normalizeHttpMethods(rawMethods, rawPolicy) {
  let policy = null;
  if (rawPolicy !== undefined) {
    if (typeof rawPolicy !== 'string') throw new LabError('badScope', { field: 'destructivePolicy' });
    const p = rawPolicy.trim().toLowerCase();
    if (p === 'read_only' || p === 'none') policy = 'read_only';
    else if (p === 'allow_mutating' || p === 'allow' || p === 'explicit') policy = 'allow_mutating';
    else throw new LabError('badScope', { field: 'destructivePolicy' });
  }
  if (rawMethods === undefined) {
    return { allowedHttpMethods: DEFAULT_HTTP_METHODS.slice(), destructivePolicy: policy || 'read_only' };
  }
  if (!Array.isArray(rawMethods) || rawMethods.length === 0 || rawMethods.length > VALID_HTTP_METHODS.length) {
    throw new LabError('badScope', { field: 'allowedHttpMethods' });
  }
  const seen = new Set();
  const methods = [];
  for (const m of rawMethods) {
    if (typeof m !== 'string') throw new LabError('badScope', { field: 'allowedHttpMethods' });
    const up = m.trim().toUpperCase();
    if (!VALID_HTTP_METHODS.includes(up)) throw new LabError('badScope', { field: 'allowedHttpMethods' });
    if (!seen.has(up)) {
      seen.add(up);
      methods.push(up);
    }
  }
  const hasDestructive = methods.some((m) => DESTRUCTIVE_HTTP_METHODS.has(m));
  if (policy === 'read_only' && hasDestructive) {
    throw new LabError('badScope', { field: 'allowedHttpMethods', detail: 'destructive HTTP methods conflict with destructivePolicy read_only' });
  }
  return { allowedHttpMethods: methods, destructivePolicy: policy || (hasDestructive ? 'allow_mutating' : 'read_only') };
}

function isBadNumericInput(raw) {
  return typeof raw === 'boolean' || raw === null || (typeof raw === 'string' && !raw.trim());
}

function normalizeRateLimit(rawRate) {
  if (rawRate === undefined) return { ...RATE_LIMIT_DEFAULTS };
  if (!rawRate || typeof rawRate !== 'object' || Array.isArray(rawRate)) throw new LabError('badScope', { field: 'rateLimit' });
  if (rawRate.requestsPerMin !== undefined && isBadNumericInput(rawRate.requestsPerMin)) {
    throw new LabError('badBudget', { field: 'rateLimit.requestsPerMin', min: 1, max: RATE_LIMIT_CAPS.requestsPerMin });
  }
  const rpm = rawRate.requestsPerMin !== undefined ? Number(rawRate.requestsPerMin) : RATE_LIMIT_DEFAULTS.requestsPerMin;
  if (!Number.isInteger(rpm) || rpm <= 0 || rpm > RATE_LIMIT_CAPS.requestsPerMin) {
    throw new LabError('badBudget', { field: 'rateLimit.requestsPerMin', min: 1, max: RATE_LIMIT_CAPS.requestsPerMin });
  }
  if (rawRate.maxBodyBytes !== undefined && isBadNumericInput(rawRate.maxBodyBytes)) {
    throw new LabError('badBudget', { field: 'rateLimit.maxBodyBytes', min: 1, max: RATE_LIMIT_CAPS.maxBodyBytes });
  }
  const maxBodyBytes = rawRate.maxBodyBytes !== undefined ? Number(rawRate.maxBodyBytes) : RATE_LIMIT_DEFAULTS.maxBodyBytes;
  if (!Number.isInteger(maxBodyBytes) || maxBodyBytes <= 0 || maxBodyBytes > RATE_LIMIT_CAPS.maxBodyBytes) {
    throw new LabError('badBudget', { field: 'rateLimit.maxBodyBytes', min: 1, max: RATE_LIMIT_CAPS.maxBodyBytes });
  }
  return { requestsPerMin: rpm, maxBodyBytes };
}

function budgetOf(raw, key) {
  const rawVal = raw && raw[key] !== undefined ? raw[key] : undefined;
  if (rawVal === undefined) return BUDGET_DEFAULTS[key];
  const time = key === 'timeLimitMin';
  const v = typeof rawVal === 'number' || (typeof rawVal === 'string' && rawVal.trim()) ? Number(rawVal) : NaN;
  if (!Number.isFinite(v) || v > BUDGET_CAPS[key] || (time ? v < 0 : v < 1 || !Number.isInteger(v))) {
    throw new LabError('badBudget', { field: key, min: time ? 0 : 1, max: BUDGET_CAPS[key] });
  }
  return v;
}

// raw (the request's scope) → the contract. workspace: the session's folder (absolute)
export function normalizeScope(raw, { workspace, track }) {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  if (r.approved !== true) throw new LabError('scopeNotApproved', {}, 409);
  if (!TRACKS.includes(track)) throw new LabError('badTrack');
  const ws = path.resolve(String(workspace || ''));
  if (!workspace || !fs.existsSync(ws)) throw new LabError('noWorkspace');
  // the work folder may not be (in) the app's data folder, and may not hold its key files
  if (inDataFolder(ws) || keyShapeOf(ws)) throw new LabError('keyFile', { detail: 'the work folder is in the data folder' });
  const targetKind = r.targetKind === undefined ? 'local_repo' : r.targetKind;
  if (!TARGET_KINDS.includes(targetKind)) throw new LabError('badScope', { field: 'targetKind' });
  if (targetKind === 'authorized_external') {
    // No ALWAYS approval is permitted for authorized_external: every run must explicitly approve its Scope Contract.
    if (r.alwaysAllow !== undefined || r.allowAlways !== undefined || r.persistApproval !== undefined) {
      throw new LabError('badScope', { field: 'alwaysAllow', detail: 'ALWAYS approval is forbidden for authorized_external' });
    }
    if (!r.rateLimit || typeof r.rateLimit !== 'object' || Array.isArray(r.rateLimit) || r.rateLimit.requestsPerMin === undefined) {
      throw new LabError('needRateLimit');
    }
  }
  const list = (v, field) => {
    if (v === undefined) return [];
    if (!Array.isArray(v) || v.length > MAX_PATHS) throw new LabError('badScope', { field });
    return v;
  };
  const pathKey = (rel) => (WIN ? rel.toLowerCase() : rel);
  const allowedPaths = [];
  const allowedSeen = new Set();
  for (const p of list(r.allowedPaths, 'allowedPaths')) {
    const rel = relInside(ws, p);
    if (!rel) throw new LabError('outsideRoots', { path: String(p).slice(0, 200) });
    const k = pathKey(rel);
    if (!allowedSeen.has(k)) {
      allowedSeen.add(k);
      allowedPaths.push(rel);
    }
  }
  const immutablePaths = [];
  const immSeen = new Set();
  for (const p of list(r.immutablePaths, 'immutablePaths')) {
    const rel = relInside(ws, p);
    if (!rel) throw new LabError('outsideRoots', { path: String(p).slice(0, 200) });
    // (only read and hashed; the work folder itself is never the data folder, checked above)
    const k = pathKey(rel);
    if (!immSeen.has(k)) {
      immSeen.add(k);
      immutablePaths.push(rel);
    }
  }
  const allowedOrigins = [];
  const originSeen = new Set();
  for (const o of list(r.allowedOrigins, 'allowedOrigins')) {
    const bad = checkOrigin(o, { targetKind });
    if (bad) throw new LabError(bad.code, { origin: String(o).slice(0, 200) });
    const normalized = new URL(String(o).trim()).origin;
    if (!originSeen.has(normalized)) {
      originSeen.add(normalized);
      allowedOrigins.push(normalized);
    }
  }
  if (targetKind === 'authorized_external' && allowedOrigins.length === 0) {
    throw new LabError('needExternalOrigins');
  }
  const { allowedHttpMethods, destructivePolicy } = normalizeHttpMethods(r.allowedHttpMethods, r.destructivePolicy);
  const rateLimit = normalizeRateLimit(r.rateLimit);
  // D7 (a): crunch-mouse GUI access is OFF by default (allowedWindows = []); only explicit non-empty allowlist enables it for audit runs
  const rawWindows = list(r.allowedWindows, 'allowedWindows');
  if (rawWindows.length > MAX_WINDOWS) throw new LabError('badScope', { field: 'allowedWindows' });
  const allowedWindows = [];
  const winSeen = new Set();
  for (const w of rawWindows) {
    const bad = checkWindowPattern(w);
    if (bad) throw new LabError(bad.code, { field: 'allowedWindows', window: String(w || '').slice(0, 120), detail: bad.detail });
    const clean = String(w).trim();
    const wk = clean.toLowerCase();
    if (!winSeen.has(wk)) {
      winSeen.add(wk);
      allowedWindows.push(clean);
    }
  }
  const mouseAllowed = track === 'audit' && allowedWindows.length > 0;
  const ev = r.evaluator && typeof r.evaluator === 'object' ? r.evaluator : {};
  const evaluator = {
    test: typeof ev.test === 'string' ? ev.test.trim() : '',
    bench: typeof ev.bench === 'string' ? ev.bench.trim() : '',
    better: ev.better === 'higher' ? 'higher' : 'lower',
    runs: Number.isInteger(ev.runs) && ev.runs >= 1 && ev.runs <= 7 ? ev.runs : 3,
    timeoutSec: Number.isInteger(ev.timeoutSec) && ev.timeoutSec >= 1 && ev.timeoutSec <= 1800 ? ev.timeoutSec : 120,
    minGain: typeof ev.minGain === 'number' && ev.minGain >= 0 && ev.minGain < 1 ? ev.minGain : 0.01,
  };
  for (const c of [evaluator.test, evaluator.bench]) {
    const bad = checkCommand(c);
    if (bad) throw new LabError(bad.code, { detail: bad.why });
  }
  if (track === 'optimize' && !evaluator.bench) throw new LabError('needBench');
  const budgets = {};
  for (const k of Object.keys(BUDGET_DEFAULTS)) budgets[k] = budgetOf(r.budgets, k);
  // D7 (a): Reference Vault external search (crunch-search) is OFF by default; only runs with explicit searchAllowed: true
  const searchAllowed = r.searchAllowed === true;
  const openProblems = list(r.openProblems, 'openProblems')
    .map((x) => (typeof x === 'string' ? x.trim().slice(0, 240) : ''))
    .filter(Boolean)
    .slice(0, 20);
  const searchQueries = list(r.searchQueries, 'searchQueries')
    .map((x) => (typeof x === 'string' ? x.trim().slice(0, 200) : ''))
    .filter(Boolean)
    .slice(0, 10);
  return {
    version: 1,
    approved: true,
    track,
    targetKind,
    workspace: ws,
    allowedRoots: [ws, ...allowedPaths.map((p) => path.join(ws, p))],
    allowedPaths,
    immutablePaths,
    immutableDigests: null, // set by freezeContract, from the base every branch starts from
    allowedOrigins,
    deniedOrigins: [
      `http://127.0.0.1:${PROD_PORT}`,
      `http://localhost:${PROD_PORT}`,
      `https://127.0.0.1:${PROD_PORT}`,
      `https://localhost:${PROD_PORT}`,
      `http://[::1]:${PROD_PORT}`,
      `https://[::1]:${PROD_PORT}`,
      'http://169.254.169.254',
      'https://169.254.169.254',
    ],
    allowedHttpMethods,
    destructivePolicy,
    rateLimit,
    allowedWindows,
    mouseAllowed,
    evaluator,
    budgets,
    searchAllowed,
    ...(openProblems.length ? { openProblems } : {}),
    ...(searchQueries.length ? { searchQueries } : {}),
    // D2 (a): one provider only is allowed; the refuter then has the same provider and the ledger says so
    allowSameProvider: r.allowSameProvider !== false,
    approvedAt: Number.isFinite(r.approvedAt) ? r.approvedAt : Date.now(),
  };
}

// hash one file or a whole directory (sorted relative entries) so protecting a directory in immutablePaths catches edits inside it
function hashTarget(abs) {
  const st = fs.lstatSync(abs);
  if (st.isSymbolicLink()) return `symlink:${sha(fs.readlinkSync(abs))}`;
  if (st.isFile()) return sha(fs.readFileSync(abs));
  if (!st.isDirectory()) return null;
  const h = crypto.createHash('sha256');
  const stats = { files: 0 };
  const walkHash = (dir, prefix = '') => {
    const ents = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of ents) {
      if (HASH_SKIP.has(e.name)) continue;
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      const full = path.join(dir, e.name);
      if (e.isSymbolicLink()) {
        h.update(`L\t${rel}\t${fs.readlinkSync(full)}\n`);
      } else if (e.isDirectory()) {
        h.update(`D\t${rel}\n`);
        walkHash(full, rel);
      } else if (e.isFile()) {
        if (++stats.files > HASH_MAX_FILES) throw new Error('immutable directory too large');
        h.update(`F\t${rel}\t${sha(fs.readFileSync(full))}\n`);
      }
    }
  };
  walkHash(abs);
  return `dir:${h.digest('hex')}`;
}

export function hashFiles(root, rels) {
  const out = {};
  for (const rel of rels) {
    try {
      out[rel] = hashTarget(path.join(root, rel));
    } catch {
      out[rel] = null;
    }
  }
  return out;
}

const deepFreeze = (o) => {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
};

export function evalDigestOf(contract, digests) {
  const parts = Object.keys(digests || {}).sort().map((k) => `${k}\t${digests[k] || '-'}`);
  parts.push(
    `targetKind\t${contract.targetKind || 'local_repo'}`,
    `test\t${contract.evaluator.test}`,
    `bench\t${contract.evaluator.bench}`,
    `origins\t${(contract.allowedOrigins || []).slice().sort().join(',')}`,
    `methods\t${(contract.allowedHttpMethods || DEFAULT_HTTP_METHODS).slice().sort().join(',')}`,
    `destructive\t${contract.destructivePolicy || 'read_only'}`,
    `rate\t${contract.rateLimit ? `${contract.rateLimit.requestsPerMin}:${contract.rateLimit.maxBodyBytes}` : `${RATE_LIMIT_DEFAULTS.requestsPerMin}:${RATE_LIMIT_DEFAULTS.maxBodyBytes}`}`,
    `windows\t${(contract.allowedWindows || []).slice().sort().join(',')}`,
  );
  return sha(parts.join('\n'));
}

// the contract as it is locked (L1): with the immutable files' digests and one digest over itself
export function freezeContract(contract, digests) {
  const c = JSON.parse(JSON.stringify(contract));
  c.immutableDigests = { ...digests };
  c.evalDigest = evalDigestOf(c, c.immutableDigests);
  c.digest = contractDigest(c);
  return deepFreeze(c);
}

// JSON with the keys of every object sorted: the same contract gives the same text
export function stableJson(v) {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stableJson(v[k])}`).join(',')}}`;
  return JSON.stringify(v === undefined ? null : v);
}

export function contractDigest(c) {
  const { digest, ...rest } = c;
  return sha(stableJson(rest));
}

// a branch's folder against the contract: any immutable file changed, added or removed is tampering
export function tamperOf(root, contract) {
  const now = hashFiles(root, contract.immutablePaths);
  const changed = contract.immutablePaths.filter((rel) => now[rel] !== contract.immutableDigests[rel]);
  return { ok: changed.length === 0, changed, digests: now };
}
