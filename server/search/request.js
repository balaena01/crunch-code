import { SearchFault, bibliographic, diagnosticOf, fail, MAX_BYTES, MiB, PAGE_HTTP_403, pageUrl, refusePage, sourceOf } from './policy.js';
import { limits, pinnedGet, siteQueue, unpack } from './transport.js';

const transfers = new Set([301, 302, 303, 307, 308]);

function expiry(h, now, max = 86400000) {
  const control = h['cache-control'] || '';
  if (/\b(?:no-cache|no-store)\b/i.test(control)) return 0;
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

// Abort must release the site slot and finish its audit even when a transport
// or decompressor stops responding. Late completions cannot be used.
async function interruptible(work, signal) {
  let abort;
  const stopped = new Promise((_, reject) => {
    abort = () => reject(new SearchFault('cancelled'));
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
  });
  try { return await Promise.race([work, stopped]); }
  finally { signal.removeEventListener('abort', abort); }
}

export class Request {
  constructor({ transport = pinnedGet, queue = siteQueue, now = Date.now, signal, guard, audit,
    host, path, ttl, deadline = now() + ttl, interactive = false, library }) {
    Object.assign(this, { transport, queue, now, signal, guard, audit, host, path, library, deadline, interactive });
    this.requests = this.bytes = this.hits = 0;
    this.querySent = false;
  }

  check() {
    if (this.signal.aborted) fail(this.signal.reason === 'timeout' ? 'timeout' : 'cancelled', this.signal.reason === 'timeout' ? 'deadline' : undefined);
    if (this.now() >= this.deadline) fail('timeout', 'deadline');
    this.guard();
  }

  async get(u, type, old, oneOff = false) {
    this.check();
    if (type !== 'page' && u.hostname !== this.host) fail('redirect_denied');
    if (this.requests >= 100) fail('limit');
    if (this.deadline - this.now() <= 3000) fail(this.interactive ? 'timeout' : 'limit');
    const [limit, inflated] = limits(type);
    const until = Math.min(this.deadline, this.now() + 30000);
    const ac = new AbortController();
    const abort = () => ac.abort();
    this.signal.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(abort, Math.max(1, until - this.now()));
    const check = () => {
      this.check();
      if (ac.signal.aborted || this.now() >= until) fail('timeout');
    };
    const site = u.hostname.split('.').slice(-2).join('.');
    let finish, received = 0, outcome = 'ok', diagnostic;
    try {
      const reply = await this.queue.run(site, 1000, ac.signal, check, async () => {
        check();
        this.requests++;
        if (type === 'api') this.querySent = true;
        finish = this.audit({ host: u.hostname, type });
        const work = this.transport(u, { signal: ac.signal, limit, type, validators: validators(old), check,
          interactive: this.interactive });
        const out = await interruptible(work, ac.signal);
        received = out.raw?.length || 0;
        return out;
      }, u.hostname);
      check();
      const { status } = reply;
      // Discard cookies unconditionally; never store or send cookies.
      const { 'set-cookie': _c1, 'set-cookie2': _c2, ...headers } = reply.headers || {};
      if (status === 404 || status === 410) {
        outcome = 'not_found';
        return { status, headers };
      }
      if (status === 401 || status === 403 || status === 407) {
        if (type === 'page' && oneOff && !old) {
          refusePage(status === 403 ? PAGE_HTTP_403 : 'page_auth_required');
        }
        fail('not_public', 'http_' + status);
      }
      if (transfers.has(status) || status === 304) return { status, headers };
      if (status !== 200) fail('unavailable', status >= 500 ? 'http_5xx' : 'http_status');
      if (reply.raw.length > limit) fail('too_large', 'size');
      const body = await interruptible(unpack(reply, Math.min(inflated, 100 * MiB - this.bytes)), ac.signal);
      this.bytes += body.bytes;
      check();
      return { status, headers, ...body };
    } catch (err) {
      outcome = this.signal.aborted && this.signal.reason !== 'timeout' ? 'cancelled' :
        ac.signal.aborted || this.now() >= until ? 'timeout' :
        err instanceof SearchFault ? err.message : 'unavailable';
      check();
      diagnostic = diagnosticOf(err);
      if (err instanceof SearchFault) throw err;
      fail('unavailable', 'network');
    } finally {
      finish?.(outcome, received, diagnostic);
      clearTimeout(timer);
      this.signal.removeEventListener('abort', abort);
    }
  }

  async page(value, type = 'page', previous = null, latest = false, { oneOff = false } = {}) {
    const first = pageUrl(value);
    first.hash = '';
    if (type !== 'page' && (first.hostname !== this.host || !first.pathname.startsWith(this.path))) fail('url_denied');
    const redirects = [];
    let u = first;
    for (let i = 0; i <= 5; i++) {
      this.check();
      const old = previous?.url === u.href ? previous : null;
      if (!latest && old?.until > this.now()) {
        this.hits++;
        return { ...old, cached: true };
      }
      const reply = await this.get(u, type, old, oneOff);
      if (transfers.has(reply.status)) {
        const next = pageUrl(reply.headers.location, u);
        next.hash = '';
        if (type !== 'page' && (next.origin !== first.origin || !next.pathname.startsWith(this.path) ||
            (sourceOf(first) && sourceOf(next) !== sourceOf(first)))) fail('redirect_denied');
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
        return { ...old, headers, checked: now, until: expiry(headers, now), storable: true, revalidated: true };
      }
      if (type === 'sitemap' ? !/^(?:text|application)\/xml$/.test(reply.contentType) :
        !/^(?:text\/(?:html|markdown|plain|x-markdown|xml)|application\/(?:xhtml\+xml|xml|json))$/.test(reply.contentType)) {
        fail('invalid_document');
      }
      return {
        ...reply, url: u.href, requested: first.href, redirects, fetched: now, checked: now,
        until: expiry(reply.headers, now), storable: true,
      };
    }
    fail('redirect_denied');
  }

  async bibliography(q) {
    return this.searchJson(bibliographic(q));
  }

  async searchJson(u, { withPolicy = false } = {}) {
    const r = await this.get(u, 'api', null, withPolicy);
    if (transfers.has(r.status)) fail('redirect_denied', 'redirect');
    if (r.status === 404 || r.status === 410) fail('invalid_document', 'http_404');
    if (r.status !== 200) fail('invalid_document', 'http_status');
    if (!/^application\/(?:[\w.-]+\+)?json$/i.test(r.contentType)) fail('invalid_document', 'content_type');
    let data;
    try { data = JSON.parse(r.text); } catch { fail('invalid_document', 'json_parse'); }
    if (!withPolicy) return data;
    return { data, excerptsAllowed: true, shareLimit: MAX_BYTES };
  }
}
