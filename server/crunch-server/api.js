// CrunchServer's partner API (docs/internal/crunch-server.md 4): what an outside AI partner calls, on the partner
// doors only (listen.js: never the page's port 3939). Every request:
//   1. comes from the tailnet: the name door (127.0.0.1 behind `tailscale serve`) takes only what serve forwarded
//      from a tailnet address (X-Forwarded-For 100.64.0.0/10); the IP door (this PC's Tailscale address) only a
//      tailnet address. Anything else (a program on this PC, the LAN) → 403 not_tailnet
//   2. carries its partner's token: "Authorization: Bearer <64 hex>" → 401 unauthorized
//   3. is from the partner's device: the first one it came from is pinned (registry.js pin); another → 403
//      wrong_device, until the user takes the pin off. A switched-off partner → 403 partner_off
//   4. keeps to the limits: 240 requests a minute, 2 waiting GETs, 8 MB a body → 429 / 413
// Errors: { error: { code, message } }. The token is never written anywhere (not in a log, not in an answer).
//   GET  /v1/me                          { partner: { id, label }, server, limits, session: { id, title } }
//   POST /v1/messages                    { text?, files?: [{ name, mime?, data }] } → 202 { session, state, files }:
//                                        the partner's own message to its own session (home.js)
//   GET  /v1/jobs/next?wait=<0-30>[&full=1]  the next job (200), or 204 after the wait. JSON only (its words: `note`).
//                                        From a conversation's second job on, request.messages are the new ones only
//                                        (new_from); full=1: the partner lost its conversations, they come whole again
//   GET  /v1/jobs/:id                    { job, state, accepted_seq, resume }
//   GET  /v1/jobs/:id/full               the job with its whole conversation (the partner lost the earlier messages)
//   POST /v1/jobs/:id/events             { seq, events: [...] } → { accepted_seq }
//   POST /v1/jobs/:id/done               { finish_reason?, usage? }
//   POST /v1/jobs/:id/completion         an OpenAI chat.completion (the whole answer at once)
//   POST /v1/jobs/:id/fail               { message }
//   POST /v1/jobs/:id/files              { name, mime, data (base64) } → 201 { path, name, bytes } (20 MB, 10 a job)
//   GET  /v1/jobs/:id/images/<n>         a picture of a request over 32 MB (its image_url points here)
import { callError } from './relay.js';

// 100.64.0.0/10 (CGNAT, Tailscale), as server/tailnet.js reads it
export const TAILNET_IP = /^(::ffff:)?100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}$/;
const LOOPBACK = /^(::ffff:)?127\.|^::1$/;
export const API_LIMITS = { perMinute: 240, waits: 2, bodyBytes: 8 * 1024 * 1024, fileBodyBytes: 28 * 1024 * 1024, waitSeconds: 30 };

// the tailnet address the request came from, or null (door: 'name' | 'ip')
export function deviceOf(req, door) {
  const remote = String((req.socket && req.socket.remoteAddress) || '');
  if (door === 'ip') return TAILNET_IP.test(remote) ? remote.replace(/^::ffff:/, '') : null;
  if (!LOOPBACK.test(remote)) return null;
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return TAILNET_IP.test(fwd) ? fwd.replace(/^::ffff:/, '') : null;
}

const bearerOf = (req) => {
  const m = /^Bearer\s+([0-9a-f]{64})\s*$/i.exec(String(req.headers.authorization || ''));
  return m ? m[1].toLowerCase() : '';
};

function send(res, status, body) {
  if (res.writableEnded || res.destroyed) return;
  if (body == null) {
    res.writeHead(status, { 'Cache-Control': 'no-store' });
    res.end();
    return;
  }
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}
const fail = (res, status, code, message, head = {}) => {
  for (const [k, v] of Object.entries(head)) res.setHeader(k, v);
  send(res, status, { error: { code, message } });
};

// a body over the limit is read to its end and dropped, so the 413 answer reaches the partner; one far over it
// rejects immediately with 413 too_large and destroys the stream so it never hangs or becomes a generic 500
export function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let done = false;
    const chunks = [];
    const finish = (err, val) => {
      if (done) return;
      done = true;
      if (err) reject(err);
      else resolve(val);
    };
    const tooLarge = () => callError(413, 'too_large', `the body is over ${limit} bytes`);
    req.on('data', (c) => {
      if (done) return;
      size += c.length;
      if (size <= limit) chunks.push(c);
      else if (size > limit * 2) {
        finish(tooLarge());
        req.destroy();
      }
    });
    req.on('end', () => finish(size > limit ? tooLarge() : null, size > limit ? undefined : Buffer.concat(chunks).toString('utf8')));
    req.on('error', (err) => finish(size > limit ? tooLarge() : err));
    req.on('close', () => {
      if (!done) finish(size > limit ? tooLarge() : new Error('request closed'));
    });
  });
}

async function readJson(req, limit) {
  const text = await readBody(req, limit);
  if (!text.trim()) return {};
  try {
    const v = JSON.parse(text);
    if (v && typeof v === 'object') return v;
  } catch {
    /* below */
  }
  throw callError(400, 'bad_request', 'the body must be one JSON object');
}

const RATE_WINDOW_MS = 60000;
const RATE_PRUNE_AT = 64;

// Sliding-window rate limiter per partner id; sweeps expired entries periodically and when map size grows so
// disconnected partners do not stay in memory.
export function createRateLimiter({ windowMs = RATE_WINDOW_MS, max = API_LIMITS.perMinute, pruneAt = RATE_PRUNE_AT } = {}) {
  const rate = new Map();
  let lastSweep = 0;
  const sweep = (now = Date.now()) => {
    for (const [k, ts] of rate) {
      const kept = ts.filter((t) => now - t < windowMs);
      if (kept.length) rate.set(k, kept);
      else rate.delete(k);
    }
    lastSweep = now;
  };
  const check = (id, now = Date.now()) => {
    if (rate.size >= pruneAt || (rate.size > 0 && now - lastSweep >= windowMs)) sweep(now);
    const list = (rate.get(id) || []).filter((t) => now - t < windowMs);
    if (list.length >= max) {
      if (list.length) rate.set(id, list);
      else rate.delete(id);
      return true;
    }
    list.push(now);
    rate.set(id, list);
    return false;
  };
  return { check, sweep, map: rate };
}

// host: the CrunchServer (host.js); version: Crunch Code's version; whois(ip) → the device's name, or null
// extra(req, res, ctx) → true when it answered (the MCP door and the files: later stages), else false
export function partnerApi({ host, version = '', whois = async () => null, extra = null }) {
  const { registry, relay } = host;
  const limiter = createRateLimiter(); // partner → [times of the last minute's requests]
  const overRate = (id) => limiter.check(id);
  const names = new Map(); // ip → { name, at }
  const nameOf = async (ip) => {
    const hit = names.get(ip);
    if (hit && Date.now() - hit.at < 5 * 60 * 1000) return hit.name;
    let name = null;
    try {
      name = await whois(ip);
    } catch {
      name = null;
    }
    names.set(ip, { name, at: Date.now() });
    return name;
  };

  return async function handle(req, res, door) {
    try {
      const url = new URL(req.url, 'http://partner.local');
      const p = url.pathname;
      const m = req.method;
      const ip = deviceOf(req, door);
      if (!ip) return fail(res, 403, 'not_tailnet', 'CrunchServer answers only devices on your tailnet');
      const partner = registry.find(bearerOf(req));
      if (!partner) return fail(res, 401, 'unauthorized', 'a valid partner token is needed (Authorization: Bearer <token>)');
      if (!partner.enabled) return fail(res, 403, 'partner_off', 'this partner is switched off in Crunch Code');
      if (partner.node && partner.node.ip !== ip) return fail(res, 403, 'wrong_device', 'this partner is pinned to another device; the user can take the pin off in Crunch Code');
      if (overRate(partner.id)) return fail(res, 429, 'rate_limited', `over ${API_LIMITS.perMinute} requests a minute`, { 'Retry-After': '10' });
      const name = await nameOf(ip);
      if (!partner.node) registry.pin(partner.id, { ip, name: name || ip });
      relay.noteSeen(partner.id, { ip, name: name || ip });
      const ctx = { partner, ip, name, p, m, url, readJson: (limit = API_LIMITS.bodyBytes) => readJson(req, limit) };
      if (extra && (await extra(req, res, ctx))) return;

      if (p === '/v1/me' && m === 'GET') {
        // (a partner asks who it is when it starts: whatever it had of its conversations, the next jobs are whole)
        relay.forget(partner.id);
        const home = host.home ? host.home.sessionOf(partner.id) : null;
        return send(res, 200, { partner: { id: partner.id, label: partner.label, vision: partner.vision, parallel: partner.parallel }, server: { name: 'Crunch Code', version }, limits: { ...API_LIMITS, lease_seconds: Math.round(relay.leaseMs / 1000) }, ...(home ? { session: { id: home.id, title: home.title } } : {}) });
      }
      // a message of the partner's own, to its own session (home.js deliver): a turn starts there, or it waits in the
      // queue. Files ride along (base64, 20 MB each); the body is up to 28 MB
      if (p === '/v1/messages') {
        if (m !== 'POST') return fail(res, 405, 'method', 'this path takes POST');
        if (!host.home) return fail(res, 503, 'not_ready', 'Crunch Code is starting; try again in a moment');
        return send(res, 202, host.home.deliver(partner.id, await ctx.readJson(API_LIMITS.fileBodyBytes)));
      }
      if (p === '/v1/jobs/next' && m === 'GET') {
        const wait = Math.max(0, Math.min(API_LIMITS.waitSeconds, Number(url.searchParams.get('wait')) || 0));
        if (wait > 0 && relay.openWaits(partner.id) >= API_LIMITS.waits) return fail(res, 429, 'rate_limited', `at most ${API_LIMITS.waits} waiting requests at a time`, { 'Retry-After': '5' });
        let closed = false;
        const alive = () => !closed && !res.writableEnded && !res.destroyed;
        req.on('close', () => {
          closed = true;
          relay.dropWaits(partner.id, alive);
        });
        // (full=1: the partner lost its conversations, so this job and the next ones come whole: relay.js forget)
        const job = await relay.next(partner.id, { waitMs: wait * 1000, alive, full: /^(1|true)$/.test(String(url.searchParams.get('full') || '')) });
        return job ? send(res, 200, job) : send(res, 204, null);
      }
      // a job's picture handed out as a link (a request over 32 MB: relay.js linkImages)
      const im = p.match(/^\/v1\/jobs\/(j[0-9a-f]{10})\/images\/(\d{1,4})$/);
      if (im && m === 'GET') {
        const pic = relay.image(partner.id, im[1], im[2]);
        res.writeHead(200, { 'Content-Type': pic.mime, 'Content-Length': pic.bytes.length, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
        return res.end(pic.bytes);
      }
      const jm = p.match(/^\/v1\/jobs\/(j[0-9a-f]{10})(?:\/(events|done|completion|fail|files|full))?$/);
      if (!jm) return fail(res, 404, 'not_found', 'no such path');
      const [, id, sub] = jm;
      if (!sub && m === 'GET') return send(res, 200, relay.view(partner.id, id));
      // the whole conversation of a job the partner holds (it lost its own copy of the earlier messages)
      if (sub === 'full') return m === 'GET' ? send(res, 200, relay.whole(partner.id, id)) : fail(res, 405, 'method', 'this path takes GET');
      if (!sub || m !== 'POST') return fail(res, 405, 'method', 'this path takes another method');
      // a file is 20 MB at most: its base64 is about 4/3 of that
      if (sub === 'files') return send(res, 201, relay.addFile(partner.id, id, await ctx.readJson(API_LIMITS.fileBodyBytes)));
      const body = await ctx.readJson();
      if (sub === 'events') return send(res, 200, relay.events(partner.id, id, body));
      if (sub === 'done') return send(res, 200, relay.done(partner.id, id, body));
      if (sub === 'completion') return send(res, 200, relay.completion(partner.id, id, body));
      return send(res, 200, relay.failed(partner.id, id, body));
    } catch (err) {
      if (err && err.status && err.code) return fail(res, err.status, err.code, err.message);
      console.error('crunchserver:', err && err.message ? err.message : err);
      return fail(res, 500, 'server_error', 'Crunch Code could not handle this request');
    }
  };
}
