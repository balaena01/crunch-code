import { SearchFault, bibliographic, fail, MiB, pageUrl, sourceOf } from './policy.js';
import { limits, pinnedGet, siteQueue, unpack } from './transport.js';
import { parseRobots } from './robots.js';

const transfers = new Set([301, 302, 303, 307, 308]);
const confidential = (h) => h['set-cookie'] || h['www-authenticate'] || h['content-disposition'] ||
  /(?:^|,)\s*private\b/i.test(h['cache-control'] || '') || /(?:cookie|authorization)/i.test(h.vary || '');
// Only replay responses varying on headers we send identically on every request.
const cacheable = (h) => !confidential(h) && !/\bno-store\b/i.test(h['cache-control'] || '') &&
  (!h.vary || h.vary.split(',').every((key) => /^(?:accept|accept-encoding|user-agent)$/i.test(key.trim())));

function expiry(h, now, max = 86400000) {
  const control = h['cache-control'] || '';
  if (!cacheable(h) || /\bno-cache\b/i.test(control)) return 0;
  const age = Math.max(0, Number(h.age || 0) * 1000, now - (Date.parse(h.date) || now));
  const ttl = /(?:^|,)\s*max-age\s*=\s*"?(\d+)"?/i.exec(control);
  const time = ttl ? Number(ttl[1]) * 1000 : Date.parse(h.expires) - (Date.parse(h.date) || now);
  return Number.isFinite(time) && Number.isFinite(age) ? now + Math.min(max, time - age) : 0;
}

function validators(previous) {
  const v = previous?.headers;
  if (v?.etag && /^((W\/)?"[\x21-\x7e]{1,160}")$/.test(v.etag)) return { 'if-none-match': v.etag };
  if (v?.['last-modified'] && Number.isFinite(Date.parse(v['last-modified']))) {
    return { 'if-modified-since': new Date(v['last-modified']).toUTCString() };
  }
  return {};
}

export class Request {
  constructor({ transport = pinnedGet, queue = siteQueue, now = Date.now, signal, guard, audit, host, path, ttl, library }) {
    Object.assign(this, { transport, queue, now, signal, guard, audit, host, path, library });
    this.deadline = now() + ttl;
    this.requests = this.bytes = this.hits = 0;
    this.rules = null;
  }

  check() {
    if (this.signal.aborted) fail('cancelled');
    if (this.now() >= this.deadline) fail('timeout');
    this.guard();
  }

  async get(u, type, old) {
    this.check();
    if (u.hostname !== this.host) fail('redirect_denied');
    if (this.requests >= 100 || this.deadline - this.now() <= 3000) fail('limit');
    const [limit, inflated] = limits(type);
    const start = this.now();
    const ac = new AbortController();
    const abort = () => ac.abort();
    this.signal.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(abort, Math.min(30000, Math.max(1, this.deadline - start)));
    const site = u.hostname.split('.').slice(-2).join('.');
    let finish, received = 0, outcome = 'ok';
    try {
      const reply = await this.queue.run(site, this.rules?.delay || 1000, ac.signal, () => {
        this.check();
        if (ac.signal.aborted) fail('timeout');
      }, async () => {
        this.check();
        this.requests++;
        finish = this.audit({ host: u.hostname, type });
        const out = await this.transport(u, { signal: ac.signal, limit, type, validators: validators(old), check: () => this.check() });
        received = out.raw?.length || 0;
        return out;
      }, u.hostname);
      this.check();
      if (ac.signal.aborted) fail('timeout');
      const { status, headers } = reply;
      if (status === 404 || status === 410) outcome = 'not_found';
      if (/(?:search|ai-input)\s*=\s*no/i.test(headers['content-signal'] || '')) fail('use_denied');
      if (transfers.has(status) || status === 304 || status === 404 || status === 410) return { status, headers };
      if (status === 401 || status === 403 || status === 407 || confidential(headers)) fail('not_public');
      if (status !== 200) fail('unavailable');
      if (reply.raw.length > limit) fail('too_large');
      const body = await unpack(reply, Math.min(inflated, 100 * MiB - this.bytes));
      this.bytes += body.bytes;
      this.check();
      return { status, headers, ...body };
    } catch (err) {
      outcome = this.signal.aborted ? 'cancelled' : ac.signal.aborted ? 'timeout' :
        err instanceof SearchFault ? err.message : 'unavailable';
      this.check();
      if (ac.signal.aborted) fail('timeout');
      if (err instanceof SearchFault) throw err;
      fail('unavailable');
    } finally {
      finish?.(outcome, received);
      clearTimeout(timer);
      this.signal.removeEventListener('abort', abort);
    }
  }

  async robots(u, previous) {
    if (this.rules) return this.rules;
    if (previous?.rules?.until > this.now()) {
      this.rules = previous.rules;
      return this.rules;
    }
    let file = new URL('/robots.txt', u);
    for (let i = 0; i <= 5; i++) {
      const result = await this.get(file, 'robots');
      if (transfers.has(result.status)) {
        file = pageUrl(result.headers.location, file);
        if (file.origin !== u.origin || file.pathname !== '/robots.txt') fail('robots_unavailable');
        continue;
      }
      const missing = result.status === 404 || result.status === 410;
      if (!missing && (result.status !== 200 || result.contentType !== 'text/plain')) fail('robots_unavailable');
      try { this.rules = parseRobots(missing ? '' : result.text); }
      catch (error) {
        if (error instanceof SearchFault && error.message === 'robots_denied') {
          this.library?.applyRobots(u.origin, { allows: () => false });
        }
        throw error;
      }
      this.library?.applyRobots(u.origin, this.rules);
      this.rules.until = expiry(result.headers, this.now());
      return this.rules;
    }
    fail('robots_unavailable');
  }

  async page(value, type = 'page', previous = null, latest = false) {
    const first = pageUrl(value);
    first.hash = '';
    if (first.hostname !== this.host || !first.pathname.startsWith(this.path)) fail('url_denied');
    const rules = await this.robots(first, latest ? null : previous);
    const redirects = [];
    let u = first;
    for (let i = 0; i <= 5; i++) {
      this.check();
      if (!rules.allows(u)) fail('robots_denied');
      const old = previous?.url === u.href ? previous : null;
      if (!latest && old?.until > this.now() && old.rules === rules) {
        this.hits++;
        return { ...old, cached: true };
      }
      const reply = await this.get(u, type, old);
      if (transfers.has(reply.status)) {
        const next = pageUrl(reply.headers.location, u);
        next.hash = '';
        if (next.origin !== first.origin || !next.pathname.startsWith(this.path) ||
            (type !== 'page' && next.pathname !== first.pathname) ||
            (this.path === first.pathname && next.pathname !== first.pathname) ||
            (!sourceOf(first) && next.pathname !== first.pathname) ||
            (sourceOf(first) && sourceOf(next) !== sourceOf(first))) fail('redirect_denied');
        redirects.push(next.href);
        u = next;
        continue;
      }
      const now = this.now();
      if (reply.status === 404 || reply.status === 410) {
        this.library?.revoke(u.href);
        fail('not_found');
      }
      if (reply.status === 304) {
        if (!old || !Object.keys(validators(old)).length) fail('invalid_document');
        const headers = { ...old.headers, ...reply.headers };
        if (confidential(headers)) fail('not_public');
        return { ...old, headers, rules, checked: now, until: expiry(headers, now), storable: cacheable(headers), revalidated: true };
      }
      if (type === 'sitemap' ? !/^(?:text|application)\/xml$/.test(reply.contentType) :
        !/^(?:text\/(?:html|markdown|plain|x-markdown)|application\/xhtml\+xml)$/.test(reply.contentType)) fail('invalid_document');
      if (!cacheable(reply.headers)) this.library?.revoke(u.href);
      return {
        ...reply, url: u.href, requested: first.href, redirects, rules, fetched: now, checked: now,
        until: expiry(reply.headers, now), storable: cacheable(reply.headers),
      };
    }
    fail('redirect_denied');
  }

  async bibliography(q) {
    const r = await this.get(bibliographic(q), 'api');
    if (r.status !== 200 || !/^application\/(?:[\w.-]+\+)?json$/i.test(r.contentType)) fail('invalid_document');
    try { return JSON.parse(r.text); } catch { fail('invalid_document'); }
  }
}
