// LAB Loopback Allowlist Proxy (docs/internal/lab-mode.md 4-3, Phase 3B–3C):
//   - Node built-ins only (node:http, node:https, node:net, node:dns); binds 127.0.0.1:0 (ephemeral port).
//   - Enforces ScopeContract on every HTTP request & HTTPS CONNECT tunnel:
//       1) Destination allowlist: exact allowedOrigins match only; deniedOrigins / port 3939 / embedded creds /
//          non-loopback (for local_*) -> 403 + scope_denied trace/count.
//       2) authorized_external SSRF / DNS-rebinding defense: right before connecting, resolves all IPs with
//          dns.lookup(..., { all: true }), blocks with 403 if ANY resolved IP is loopback / RFC1918 / CGNAT /
//          link-local / metadata / IPv6 ULA / link-local / IPv4-mapped private, and pins the verified resolved
//          IP directly into the upstream socket/request lookup hook so DNS rebinding cannot occur.
//       3) Method allowlist: methods outside allowedHttpMethods -> 403.
//          CONNECT is refused (403) for http:// origins and whenever HTTP policy is read_only (since encrypted
//          tunnels bypass method/body inspection).
//       4) Rate limit (sliding 60s window): reserved BEFORE reading request body; > rateLimit.requestsPerMin ->
//          immediate 429 + Connection: close.
//          Body size limit: > rateLimit.maxBodyBytes -> 413 + Connection: close + socket destroy (both Content-Length
//          and streamed bytes).
//   - Masks all sensitive headers, Referer/Location query params, JWTs, JSON/kv secrets, tokens, emails, and home
//     paths before recording traces or building Evidence (kind: 'http_trace', harnessExecuted: true, redacted: true).
//   - Tracks all active sockets so close() tears down keep-alive and CONNECT sockets cleanly with zero leftovers.
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { checkOrigin, checkRawOriginSyntax, isPrivateOrSpecialIp, DEFAULT_HTTP_METHODS, DESTRUCTIVE_HTTP_METHODS, PROD_PORT, RATE_LIMIT_DEFAULTS } from './scope.js';
import { LabRefused } from './gate.js';
import { maskText } from './report.js';
import { redactProxyFields } from '../secret-fields.js';

const MAX_TRACES = 500;
const PREVIEW_BYTES = 1024;
const UPSTREAM_TIMEOUT_MS = 30000;
const CONNECT_TIMEOUT_MS = 30000;
const MAX_RESPONSE_BYTES = 32 * 1024 * 1024;

const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailers',
  'transfer-encoding',
  'upgrade',
]);

const SENSITIVE_HEADER_RE = /^(?:authorization|proxy-authorization|cookie|set-cookie|x-api-key|api-key|x-auth-token|x-access-token|x-session-token|x-csrf-token|x-xsrf-token|proxy-authenticate|www-authenticate)$|(?:token|secret|key|auth|cookie|session|password|passwd|credential)/i;
const URL_HEADER_NAMES = new Set(['referer', 'referrer', 'location']);
const SENSITIVE_QUERY_RE = /(?:token|secret|key|auth|pass|pwd|email|mail|session|cookie|jwt|code|credential)/i;
const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{6,}\b/g;
export function maskProxyText(raw) {
  return maskText(redactProxyFields(String(raw ?? ''))).replace(JWT_RE, '[JWT]');
}

export function maskProxyUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || ''));
    u.username = '';
    u.password = '';
    for (const [k] of [...u.searchParams.entries()]) {
      if (SENSITIVE_QUERY_RE.test(k)) u.searchParams.set(k, '[REDACTED]');
    }
    return maskProxyText(u.toString()).slice(0, 400);
  } catch {
    return maskProxyText(String(rawUrl || '')).slice(0, 400);
  }
}

export function maskHeaders(headers) {
  const out = {};
  if (!headers || typeof headers !== 'object') return out;
  let count = 0;
  for (const [rawKey, rawVal] of Object.entries(headers)) {
    if (++count > 40) break;
    const k = String(rawKey || '').toLowerCase();
    if (!k) continue;
    if (SENSITIVE_HEADER_RE.test(k)) {
      out[k] = '[REDACTED]';
    } else {
      const text = Array.isArray(rawVal) ? rawVal.join(', ') : String(rawVal ?? '');
      out[k] = URL_HEADER_NAMES.has(k) ? maskProxyUrl(text).slice(0, 240) : maskProxyText(text).slice(0, 240);
    }
  }
  return out;
}

function dynamicHopByHop(headers) {
  const extra = new Set();
  const conn = headers && headers.connection;
  if (conn) {
    const parts = (Array.isArray(conn) ? conn.join(',') : String(conn)).split(',');
    for (const p of parts) {
      const h = p.trim().toLowerCase();
      if (h) extra.add(h);
    }
  }
  return extra;
}

function stripHopHeaders(headers) {
  const out = {};
  const dyn = dynamicHopByHop(headers);
  for (const [k, v] of Object.entries(headers || {})) {
    const lk = k.toLowerCase();
    if (HOP_BY_HOP.has(lk) || dyn.has(lk)) continue;
    out[k] = v;
  }
  return out;
}

function parseConnectAuthority(rawAuthority) {
  const s = String(rawAuthority || '').trim();
  if (!s || /[\s/@\\]/.test(s)) return null;
  let host = '';
  let portStr = '';
  if (s.startsWith('[')) {
    const close = s.indexOf(']');
    if (close <= 1) return null;
    host = s.slice(0, close + 1);
    const rest = s.slice(close + 1);
    if (!rest.startsWith(':')) return null;
    portStr = rest.slice(1);
    const inner = host.slice(1, -1);
    if (!net.isIPv6(inner)) return null;
  } else {
    const idx = s.lastIndexOf(':');
    if (idx <= 0 || s.indexOf(':') !== idx) return null;
    host = s.slice(0, idx);
    portStr = s.slice(idx + 1);
    if (!/^[a-zA-Z0-9.-]+$/.test(host)) return null;
  }
  if (!/^\d{1,5}$/.test(portStr)) return null;
  const port = Number(portStr);
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { host, hostname: host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host, port };
}

function statusForCode(code) {
  if (code === 'rateLimit') return 429;
  if (code === 'bodyTooLarge') return 413;
  return 403;
}

function parseTargetUrl(req) {
  const raw = String(req.url || '');
  let candidate = '';
  if (/^https?:\/\//i.test(raw)) {
    candidate = raw;
  } else {
    const host = req.headers && req.headers.host ? String(req.headers.host).trim() : '';
    if (!host) return null;
    candidate = `http://${host}${raw.startsWith('/') ? raw : `/${raw}`}`;
  }
  // Validate raw authority syntax BEFORE WHATWG `new URL()` normalizes octal/hex/integer/shorthand IPs or `\`.
  if (checkRawOriginSyntax(candidate)) return null;
  try {
    return new URL(candidate);
  } catch {
    return null;
  }
}

export function makePinnedLookup(address, family) {
  const fam = family === 6 ? 6 : 4;
  return (_hostname, opts, cb) => {
    const callback = typeof opts === 'function' ? opts : cb;
    const wantAll = typeof opts === 'object' && opts && opts.all === true;
    if (wantAll) {
      process.nextTick(() => callback(null, [{ address, family: fam }]));
    } else {
      process.nextTick(() => callback(null, address, fam));
    }
  };
}

export class LabAllowlistProxy {
  constructor({ contract, gate = null, runId = '', branchId = '', now = () => Date.now(), lookup = null, connect = null, onTrace = null, onDenied = null } = {}) {
    if (!contract || typeof contract !== 'object') throw new Error('LabAllowlistProxy requires a ScopeContract');
    this.contract = contract;
    this.gate = gate;
    this.runId = String(runId || '');
    this.branchId = String(branchId || '');
    this.now = now;
    this.lookup = typeof lookup === 'function' ? lookup : (host, opts) => dns.promises.lookup(host, opts);
    this._connect = typeof connect === 'function' ? connect : net.connect;
    this.onTrace = typeof onTrace === 'function' ? onTrace : null;
    this.onDenied = typeof onDenied === 'function' ? onDenied : null;
    this.server = null;
    this.port = 0;
    this.url = '';
    this.closed = false;
    this.sockets = new Set();
    this.traces = [];
    this.seq = 0;
    this._timestamps = [];
    this.stats = { total: 0, allowed: 0, denied: 0, deniedByReason: {} };
  }

  async _resolveExternalTarget(hostname) {
    const clean = String(hostname || '').trim().replace(/^\[|\]$/g, '');
    if (!clean) return { ok: false, code: 'badOrigin', detail: 'empty host' };
    const ipFamily = net.isIP(clean);
    if (ipFamily) {
      if (isPrivateOrSpecialIp(clean)) {
        return { ok: false, code: 'privateTarget', detail: `blocked IP ${clean}` };
      }
      return { ok: true, address: clean, family: ipFamily };
    }
    let records;
    try {
      records = await this.lookup(clean, { all: true, verbatim: true });
    } catch {
      return { ok: false, code: 'dnsBlocked', detail: 'DNS lookup failed' };
    }
    if (!Array.isArray(records) || records.length === 0) {
      return { ok: false, code: 'dnsBlocked', detail: 'no DNS records' };
    }
    for (const rec of records) {
      const addr = String((rec && rec.address) || '').trim();
      if (!addr || !net.isIP(addr) || isPrivateOrSpecialIp(addr)) {
        return { ok: false, code: 'privateTarget', detail: `DNS resolved to blocked IP (${addr || 'invalid'})` };
      }
    }
    const first = records[0];
    const addr = String(first.address).trim();
    const family = first.family === 6 || net.isIP(addr) === 6 ? 6 : 4;
    return { ok: true, address: addr, family };
  }

  async _checkAccess({ url, method, bodyBytes = 0, checkRate = true }) {
    const ts = this.now();
    if (this.gate) {
      try {
        await this.gate.checkTarget(url, { method, bodyBytes, now: ts, checkRate });
        return { ok: true };
      } catch (err) {
        const code = err instanceof LabRefused ? err.code : 'scopeDenied';
        return { ok: false, code, status: statusForCode(code), detail: err.detail || code };
      }
    }
    const bad = checkOrigin(url, { targetKind: this.contract.targetKind });
    if (bad) return { ok: false, code: bad.code, status: 403, detail: bad.code };
    let u;
    try {
      u = new URL(String(url));
    } catch {
      return { ok: false, code: 'badOrigin', status: 403, detail: 'badOrigin' };
    }
    const origin = u.origin;
    const denied = Array.isArray(this.contract.deniedOrigins) ? this.contract.deniedOrigins : [];
    if (denied.includes(origin)) return { ok: false, code: 'prodPort', status: 403, detail: 'prodPort' };
    const allowed = Array.isArray(this.contract.allowedOrigins) ? this.contract.allowedOrigins : [];
    if (!allowed.includes(origin)) return { ok: false, code: 'scopeDenied', status: 403, detail: 'scopeDenied' };
    const m = String(method || 'GET').trim().toUpperCase();
    const methods = Array.isArray(this.contract.allowedHttpMethods) ? this.contract.allowedHttpMethods : DEFAULT_HTTP_METHODS;
    if (m === 'CONNECT') {
      if (u.protocol !== 'https:') return { ok: false, code: 'scopeDenied', status: 403, detail: 'CONNECT requires https origin' };
      const readOnly = this.contract.destructivePolicy === 'read_only' || !methods.some((x) => DESTRUCTIVE_HTTP_METHODS.has(x));
      if (readOnly) return { ok: false, code: 'methodDenied', status: 403, detail: 'CONNECT disabled in read_only policy' };
      if (this.contract.targetKind === 'authorized_external' && !methods.includes('CONNECT')) {
        return { ok: false, code: 'methodDenied', status: 403, detail: 'CONNECT requires explicit opt-in for authorized_external' };
      }
    } else if (!methods.includes(m)) {
      return { ok: false, code: 'methodDenied', status: 403, detail: m };
    }
    const rl = this.contract.rateLimit || RATE_LIMIT_DEFAULTS;
    if (!Number.isFinite(bodyBytes) || bodyBytes < 0 || bodyBytes > rl.maxBodyBytes) {
      return { ok: false, code: 'bodyTooLarge', status: 413, detail: `${bodyBytes} > ${rl.maxBodyBytes}` };
    }
    if (checkRate) {
      const cutoff = ts - 60000;
      while (this._timestamps.length && this._timestamps[0] <= cutoff) this._timestamps.shift();
      if (this._timestamps.length >= rl.requestsPerMin) {
        return { ok: false, code: 'rateLimit', status: 429, detail: `${rl.requestsPerMin}/min` };
      }
      this._timestamps.push(ts);
    }
    return { ok: true };
  }

  _recordTrace(entry) {
    const rec = { seq: ++this.seq, at: this.now(), ...(this.branchId ? { branchId: this.branchId } : {}), ...entry };
    this.stats.total++;
    if (rec.allowed) {
      this.stats.allowed++;
    } else {
      this.stats.denied++;
      const r = rec.reason || 'scopeDenied';
      this.stats.deniedByReason[r] = (this.stats.deniedByReason[r] || 0) + 1;
    }
    this.traces.push(rec);
    if (this.traces.length > MAX_TRACES) this.traces.shift();
    if (this.onTrace) {
      try {
        this.onTrace(rec);
      } catch {
        /* isolate listener */
      }
    }
    if (!rec.allowed && this.onDenied) {
      try {
        this.onDenied(rec);
      } catch {
        /* isolate listener */
      }
    }
    return rec;
  }

  _respondBlocked(req, res, status, code, info, { closeSocket = false } = {}) {
    const shouldClose = closeSocket || status === 429 || status === 413;
    const headers = {
      'Content-Type': 'application/json; charset=utf-8',
      'X-Lab-Proxy': 'blocked',
      'X-Lab-Reason': code,
      ...(status === 429 ? { 'Retry-After': '60' } : {}),
      ...(shouldClose ? { Connection: 'close' } : {}),
    };
    this._recordTrace({
      method: info.method,
      url: info.url,
      origin: info.origin,
      allowed: false,
      status,
      reason: code,
      reqHeaders: info.reqHeaders,
      resHeaders: {},
      reqBytes: info.reqBytes || 0,
      resBytes: 0,
      preview: '',
      ms: Date.now() - info.startedAt,
    });
    if (!res.headersSent && !res.destroyed) {
      res.writeHead(status, headers);
      res.end(JSON.stringify({ error: 'scope_denied', code, status }), () => {
        if (shouldClose && req && req.socket && !req.socket.destroyed) req.socket.destroy();
      });
    } else if (shouldClose && req && req.socket && !req.socket.destroyed) {
      req.socket.destroy();
    }
  }

  async _handleHttp(req, res) {
    req.pause();
    const startedAt = Date.now();
    const method = String(req.method || 'GET').trim().toUpperCase();
    const reqHeaders = maskHeaders(req.headers);
    const target = parseTargetUrl(req);
    if (!target || (target.protocol !== 'http:' && target.protocol !== 'https:') || target.username || target.password) {
      req.resume();
      return this._respondBlocked(req, res, 403, 'badOrigin', {
        method,
        url: maskProxyUrl(req.url),
        origin: '',
        reqHeaders,
        startedAt,
      });
    }

    const maskedUrl = maskProxyUrl(target.href);
    const rl = this.contract.rateLimit || RATE_LIMIT_DEFAULTS;
    const rawLen = req.headers['content-length'];
    const declaredLen = rawLen !== undefined ? Number(rawLen) : 0;
    if (rawLen !== undefined && (!Number.isFinite(declaredLen) || declaredLen < 0 || !Number.isInteger(declaredLen))) {
      return this._respondBlocked(req, res, 400, 'badBody', { method, url: maskedUrl, origin: target.origin, reqHeaders, startedAt }, { closeSocket: true });
    }

    // Reserve rate limit BEFORE reading body so rate-limited callers cannot buffer memory on the proxy.
    // Declared oversized Content-Length fails 413 inside _checkAccess BEFORE reserving a rate slot.
    const decision = await this._checkAccess({ url: target.href, method, bodyBytes: declaredLen, checkRate: true });
    if (this.closed || res.destroyed) return;
    if (!decision.ok) {
      if (decision.status !== 429 && decision.status !== 413) req.resume();
      return this._respondBlocked(req, res, decision.status, decision.code, {
        method,
        url: maskedUrl,
        origin: target.origin,
        reqHeaders,
        reqBytes: declaredLen,
        startedAt,
      });
    }

    const cleanHost = target.hostname.replace(/^\[|\]$/g, '');
    let pinnedExternal = null;
    if (this.contract.targetKind === 'authorized_external') {
      const resolved = await this._resolveExternalTarget(cleanHost);
      if (this.closed || res.destroyed) return;
      if (!resolved.ok) {
        req.resume();
        return this._respondBlocked(req, res, 403, resolved.code, {
          method,
          url: maskedUrl,
          origin: target.origin,
          reqHeaders,
          reqBytes: declaredLen,
          startedAt,
        });
      }
      pinnedExternal = resolved;
    }

    // Buffer request body up to maxBodyBytes before forwarding so chunked bodies over limit never reach upstream.
    const chunks = [];
    let bodyBytes = 0;
    let overLimit = false;
    let aborted = false;
    let upReq = null;

    const cleanupUpstream = () => {
      aborted = true;
      chunks.length = 0;
      if (upReq && !upReq.destroyed) upReq.destroy();
    };
    req.on('aborted', cleanupUpstream);
    res.on('close', () => {
      if (!res.writableEnded) cleanupUpstream();
    });

    req.on('data', (chunk) => {
      if (overLimit || aborted) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bodyBytes += buf.length;
      if (bodyBytes > rl.maxBodyBytes) {
        overLimit = true;
        chunks.length = 0;
        req.pause();
        this._respondBlocked(
          req,
          res,
          413,
          'bodyTooLarge',
          {
            method,
            url: maskedUrl,
            origin: target.origin,
            reqHeaders,
            reqBytes: bodyBytes,
            startedAt,
          },
          { closeSocket: true },
        );
        return;
      }
      chunks.push(buf);
    });

    req.on('error', () => {
      cleanupUpstream();
      if (!res.headersSent && !res.destroyed) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8', Connection: 'close' });
        res.end(JSON.stringify({ error: 'bad_request' }));
      }
    });

    req.on('end', () => {
      if (overLimit || aborted || res.writableEnded || res.destroyed) return;
      const bodyBuf = chunks.length ? Buffer.concat(chunks) : null;
      chunks.length = 0;
      const outHeaders = stripHopHeaders(req.headers);
      outHeaders.host = target.host;
      if (bodyBuf && bodyBuf.length > 0) outHeaders['content-length'] = String(bodyBuf.length);

      const transport = target.protocol === 'https:' ? https : http;
      const reqOpts = {
        protocol: target.protocol,
        hostname: cleanHost,
        port: target.port || (target.protocol === 'https:' ? 443 : 80),
        method,
        path: `${target.pathname}${target.search}`,
        headers: outHeaders,
        timeout: UPSTREAM_TIMEOUT_MS,
        ...(pinnedExternal
          ? {
              // Dedicated single-use connection (no globalAgent pooling) so pinnedLookup is never bypassed and no keep-alive socket leaks.
              agent: false,
              lookup: makePinnedLookup(pinnedExternal.address, pinnedExternal.family),
              family: pinnedExternal.family,
              autoSelectFamily: false,
            }
          : {}),
      };
      upReq = transport.request(
        reqOpts,
        (upRes) => {
          const resHeaders = stripHopHeaders(upRes.headers);
          const previewChunks = [];
          let previewLen = 0;
          let resBytes = 0;
          let resTooLarge = false;
          if (!res.headersSent && !res.destroyed) res.writeHead(upRes.statusCode || 502, resHeaders);
          upRes.on('data', (chunk) => {
            if (aborted || resTooLarge) return;
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            resBytes += buf.length;
            if (resBytes > MAX_RESPONSE_BYTES) {
              resTooLarge = true;
              upRes.destroy(new Error('upstream response too large'));
              if (!res.destroyed) res.destroy();
              return;
            }
            if (previewLen < PREVIEW_BYTES) {
              const slice = buf.subarray(0, Math.min(buf.length, PREVIEW_BYTES - previewLen));
              previewChunks.push(slice);
              previewLen += slice.length;
            }
            if (!res.destroyed) {
              const ok = res.write(buf);
              if (!ok) {
                upRes.pause();
                res.once('drain', () => {
                  if (!aborted && !upRes.destroyed) upRes.resume();
                });
              }
            }
          });
          upRes.on('end', () => {
            if (!res.writableEnded && !res.destroyed) res.end();
            const rawPreview = previewChunks.length ? Buffer.concat(previewChunks).toString('utf8') : '';
            this._recordTrace({
              method,
              url: maskedUrl,
              origin: target.origin,
              allowed: true,
              status: upRes.statusCode || 200,
              reason: '',
              reqHeaders,
              resHeaders: maskHeaders(upRes.headers),
              reqBytes: bodyBytes,
              resBytes,
              preview: maskProxyText(rawPreview).slice(0, 400),
              ms: Date.now() - startedAt,
            });
          });
          upRes.on('error', () => {
            if (!res.writableEnded && !res.destroyed) res.end();
          });
        },
      );

      upReq.on('socket', (sock) => {
        if (!sock) return;
        this.sockets.add(sock);
        sock.once('close', () => this.sockets.delete(sock));
      });
      upReq.on('timeout', () => {
        upReq.destroy(new Error('upstream timeout'));
      });
      upReq.on('error', (err) => {
        if (aborted) return;
        this._recordTrace({
          method,
          url: maskedUrl,
          origin: target.origin,
          allowed: true,
          status: 502,
          reason: 'upstreamError',
          reqHeaders,
          resHeaders: {},
          reqBytes: bodyBytes,
          resBytes: 0,
          preview: maskProxyText(err && err.message ? err.message : 'upstream error').slice(0, 200),
          ms: Date.now() - startedAt,
        });
        if (!res.headersSent && !res.destroyed) {
          res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ error: 'upstream_error' }));
        }
      });
      if (bodyBuf && bodyBuf.length > 0) upReq.write(bodyBuf);
      upReq.end();
    });
    req.resume();
  }

  async _handleConnect(req, clientSocket, head) {
    if (typeof clientSocket.pause === 'function') clientSocket.pause();
    let upSocket = null;
    const canWriteClient = () => clientSocket.writable !== false && !clientSocket.writableEnded && !clientSocket.destroyed && typeof clientSocket.write === 'function';
    if (typeof clientSocket.on === 'function') {
      clientSocket.on('error', () => {
        if (upSocket && !upSocket.destroyed) upSocket.destroy();
      });
      clientSocket.on('close', () => {
        if (upSocket && !upSocket.destroyed) upSocket.destroy();
      });
    }
    const startedAt = Date.now();
    const reqHeaders = maskHeaders(req.headers);
    const denyTunnel = (status, code, origin = '') => {
      this._recordTrace({
        method: 'CONNECT',
        url: origin || maskProxyText(String(req.url || '')).slice(0, 200),
        origin,
        allowed: false,
        status,
        reason: code,
        reqHeaders,
        resHeaders: {},
        reqBytes: 0,
        resBytes: 0,
        preview: '',
        ms: Date.now() - startedAt,
      });
      const label = status === 429 ? 'Too Many Requests' : 'Forbidden';
      if (canWriteClient()) {
        try {
          clientSocket.write(`HTTP/1.1 ${status} ${label}\r\nX-Lab-Proxy: blocked\r\nX-Lab-Reason: ${code}\r\nConnection: close\r\n\r\n`);
        } catch {
          /* socket gone */
        }
      }
      if (!clientSocket.destroyed) clientSocket.destroy();
    };

    const parsed = parseConnectAuthority(req.url);
    if (!parsed) return denyTunnel(403, 'badOrigin');
    const rawConnectUrl = `https://${parsed.host}:${parsed.port}`;
    // Validate raw CONNECT authority BEFORE `new URL()` normalizes octal/hex/integer/shorthand IPv4 hosts.
    if (checkRawOriginSyntax(rawConnectUrl)) return denyTunnel(403, 'badOrigin');
    if (parsed.port === PROD_PORT) return denyTunnel(403, 'prodPort', rawConnectUrl);

    let targetOrigin;
    try {
      targetOrigin = new URL(rawConnectUrl).origin;
    } catch {
      return denyTunnel(403, 'badOrigin');
    }

    // CONNECT is only allowed for explicitly allowlisted https:// origins when policy is not read_only.
    // _checkAccess enforces allowedOrigins, non-read_only HTTP policy, and sliding rate limit (via gate if present).
    const decision = await this._checkAccess({ url: targetOrigin, method: 'CONNECT', bodyBytes: 0, checkRate: true });
    if (this.closed || !canWriteClient()) {
      if (!clientSocket.destroyed) clientSocket.destroy();
      return;
    }
    if (!decision.ok) return denyTunnel(decision.status, decision.code, targetOrigin);

    let connectOpts = { host: parsed.hostname, port: parsed.port };
    if (this.contract.targetKind === 'authorized_external') {
      const resolved = await this._resolveExternalTarget(parsed.hostname);
      if (this.closed || !canWriteClient()) {
        if (!clientSocket.destroyed) clientSocket.destroy();
        return;
      }
      if (!resolved.ok) return denyTunnel(403, resolved.code, targetOrigin);
      connectOpts = { host: resolved.address, port: parsed.port, family: resolved.family };
    }

    let established = false;
    upSocket = this._connect(connectOpts, () => {
      if (this.closed || !canWriteClient()) {
        upSocket.destroy();
        if (!clientSocket.destroyed) clientSocket.destroy();
        return;
      }
      established = true;
      this._recordTrace({
        method: 'CONNECT',
        url: targetOrigin,
        origin: targetOrigin,
        allowed: true,
        status: 200,
        reason: '',
        reqHeaders,
        resHeaders: {},
        reqBytes: head ? head.length : 0,
        resBytes: 0,
        preview: '',
        ms: Date.now() - startedAt,
      });
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head && head.length && upSocket.writable && !upSocket.writableEnded && !upSocket.destroyed) upSocket.write(head);
      clientSocket.resume();
      upSocket.pipe(clientSocket);
      clientSocket.pipe(upSocket);
    });

    this.sockets.add(upSocket);
    upSocket.setTimeout(CONNECT_TIMEOUT_MS, () => {
      upSocket.destroy();
      if (!clientSocket.destroyed) clientSocket.destroy();
    });
    clientSocket.setTimeout(CONNECT_TIMEOUT_MS, () => {
      clientSocket.destroy();
      if (!upSocket.destroyed) upSocket.destroy();
    });
    upSocket.on('close', () => {
      this.sockets.delete(upSocket);
      if (!clientSocket.destroyed) clientSocket.destroy();
    });
    upSocket.on('error', () => {
      if (!established && canWriteClient()) {
        try {
          clientSocket.write('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');
        } catch {
          /* ignore */
        }
      }
      if (!clientSocket.destroyed) clientSocket.destroy();
    });
  }

  async start() {
    if (this.server) return this;
    this.closed = false;
    this.server = http.createServer((req, res) => {
      this._handleHttp(req, res).catch(() => {
        if (!res.headersSent && !res.destroyed) {
          res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8', Connection: 'close' });
          res.end(JSON.stringify({ error: 'proxy_error' }));
        }
      });
    });
    this.server.on('connect', (req, sock, head) => {
      this._handleConnect(req, sock, head).catch(() => {
        if (!sock.destroyed) sock.destroy();
      });
    });
    this.server.on('connection', (sock) => {
      this.sockets.add(sock);
      sock.on('close', () => this.sockets.delete(sock));
    });
    await new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(0, '127.0.0.1', () => {
        this.server.removeListener('error', reject);
        resolve();
      });
    });
    const addr = this.server.address();
    this.port = addr && typeof addr === 'object' ? addr.port : 0;
    this.url = `http://127.0.0.1:${this.port}`;
    return this;
  }

  env() {
    if (!this.url) return {};
    return {
      HTTP_PROXY: this.url,
      HTTPS_PROXY: this.url,
      http_proxy: this.url,
      https_proxy: this.url,
      ALL_PROXY: '',
      all_proxy: '',
      NO_PROXY: '',
      no_proxy: '',
      LAB_PROXY_URL: this.url,
    };
  }

  summary() {
    return {
      active: !this.closed && !!this.server,
      url: this.url || null,
      allowedOrigins: (this.contract.allowedOrigins || []).slice(),
      allowedHttpMethods: (this.contract.allowedHttpMethods || DEFAULT_HTTP_METHODS).slice(),
      rateLimit: this.contract.rateLimit ? { ...this.contract.rateLimit } : { ...RATE_LIMIT_DEFAULTS },
      total: this.stats.total,
      allowed: this.stats.allowed,
      denied: this.stats.denied,
      deniedByReason: { ...this.stats.deniedByReason },
    };
  }

  toEvidence({ id, branchId, evalDigest = null, sinceSeq = 0 } = {}) {
    const slice = this.traces.filter((t) => t.seq > sinceSeq);
    const allowed = slice.filter((t) => t.allowed).length;
    const denied = slice.length - allowed;
    const deniedByReason = {};
    for (const t of slice) {
      if (!t.allowed) {
        const k = t.reason || 'scopeDenied';
        deniedByReason[k] = (deniedByReason[k] || 0) + 1;
      }
    }
    const lines = slice.slice(-10).map((t) => `${t.method} ${t.url} -> ${t.status}${t.allowed ? '' : ` [BLOCKED:${t.reason}]`}`);
    return {
      id: String(id || `E-http-${Date.now().toString(36)}`),
      branchId: String(branchId || this.branchId || ''),
      kind: 'http_trace',
      commands: [],
      exitCode: denied > 0 && allowed === 0 ? 1 : 0,
      harnessExecuted: true,
      redacted: true,
      evalDigest,
      createdAt: this.now(),
      metrics: {
        total: slice.length,
        allowed,
        denied,
        deniedByReason,
      },
      traces: slice.slice(-50),
      outputTail: maskProxyText(lines.join('\n')).slice(0, 2000),
    };
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    for (const sock of [...this.sockets]) {
      try {
        sock.destroy();
      } catch {
        /* ignore */
      }
    }
    this.sockets.clear();
    if (!this.server) return;
    const srv = this.server;
    this.server = null;
    await new Promise((resolve) => {
      try {
        srv.close(() => resolve());
      } catch {
        resolve();
      }
    });
  }
}

export async function startAllowlistProxy(opts = {}) {
  const proxy = new LabAllowlistProxy(opts);
  await proxy.start();
  return proxy;
}
