import { SearchFault, bibliographic, diagnosticOf, fail, MiB, pageUrl, refusePage, sourceOf } from './policy.js';
import { limits, pinnedGet, siteQueue, unpack } from './transport.js';
import { parseRobots, textPolicy } from './robots.js';

const transfers = new Set([301, 302, 303, 307, 308]);
const confidential = (h) => h['www-authenticate'] != null || h['proxy-authenticate'] != null ||
  h['authentication-info'] != null || h['proxy-authentication-info'] != null || h['set-cookie2'] != null ||
  h['content-disposition'] != null || h['cf-mitigated'] === 'challenge' ||
  /(?:^|,)\s*private\b/i.test(h['cache-control'] || '') || /(?:cookie|authorization)/i.test(h.vary || '');
const noStore = (h) => /\bno-store\b/i.test(h['cache-control'] || '');
// Only replay responses varying on headers we send identically on every request.
const supportedVary = (h) => !h.vary || h.vary.split(',').every((key) => /^(?:accept|accept-encoding|user-agent)$/i.test(key.trim()));
const cacheable = (h) => !confidential(h) && h['set-cookie'] == null && !noStore(h) && supportedVary(h);

// Describe the local decision only after the standard index has lost snippet access.
// A positive limit here means the extra index check rejected a capped preview.
function excerptTagRules(tag, policy) {
  if (policy.shareLimit > 0) return Object.freeze(['limit']);
  const rules = [];
  if ((policy.denied && /\bnosnippet\b/i.test(tag)) || /\bmax-snippet\s*:\s*0+(?=,|\s|$)/i.test(tag)) rules.push('snippet');
  if (policy.denied && /\bnoindex\b/i.test(tag)) rules.push('index');
  if (policy.denied && /\bnoai\b/i.test(tag)) rules.push('ai_use');
  if (policy.noarchive) rules.push('archive');
  return Object.freeze(rules.length ? rules : ['other']);
}

// A public first response may set a language or theme. Do not accept identifiers, combined
// headers, HttpOnly cookies or unknown attributes as evidence of a display preference.
function publicPreferences(headers, cookies) {
  const control = headers['cache-control'] || '';
  if (!/(?:^|,)\s*public\s*(?:,|$)/i.test(control) || /\bno-cache\b/i.test(control)) return false;
  const list = Array.isArray(cookies) ? cookies : [cookies];
  return list.length > 0 && list.every((value) => {
    if (typeof value !== 'string') return false;
    const [pair, ...attributes] = value.split(';').map((part) => part.trim());
    if (!/^(?:(?:lang|language|locale)=[a-z]{2}(?:[-_][a-z]{2})?|theme=(?:light|dark|system))$/i.test(pair)) return false;
    return attributes.every((part) =>
      /^(?:secure|path=\/|domain=[a-z0-9.-]+|samesite=(?:strict|lax|none)|max-age=-?\d+)$/i.test(part) ||
      /^expires=[a-z]{3}, \d{2} [a-z]{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/i.test(part));
  });
}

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
  constructor({ transport = pinnedGet, queue = siteQueue, now = Date.now, signal, guard, audit, excerptRules,
    host, path, ttl, deadline = now() + ttl, interactive = false, readAudit, library }) {
    Object.assign(this, { transport, queue, now, signal, guard, audit, excerptRules, host, path, library, deadline, interactive, readAudit });
    this.requests = this.bytes = this.hits = 0;
    this.rules = null;
  }

  check() {
    if (this.signal.aborted) fail(this.signal.reason === 'timeout' ? 'timeout' : 'cancelled');
    if (this.now() >= this.deadline) fail('timeout');
    this.guard();
  }

  async get(u, type, old, oneOff = false) {
    this.check();
    if (u.hostname !== this.host) fail('redirect_denied');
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
      const reply = await this.queue.run(site, this.rules?.delay || 1000, ac.signal, check, async () => {
        check();
        this.requests++;
        finish = this.audit({ host: u.hostname, type });
        const work = this.transport(u, { signal: ac.signal, limit, type, validators: validators(old), check,
          interactive: this.interactive });
        const out = await interruptible(work, ac.signal);
        received = out.raw?.length || 0;
        return out;
      }, u.hostname);
      check();
      const { status } = reply;
      const { 'set-cookie': cookies, ...headers } = reply.headers;
      const issuedCookie = cookies != null;
      if (status === 404 || status === 410) outcome = 'not_found';
      if (/(?:search|ai-input)\s*=\s*no/i.test(headers['content-signal'] || '')) fail('use_denied');
      // Only an unsaved page GET can produce this diagnostic, never its robots check.
      if (status === 403 && type === 'page' && oneOff && !old) refusePage();
      const rejectHeaders = () => {
        if (status === 200 && type === 'page' && oneOff && this.readAudit) this.readAudit.publicCheck = 'headers';
        fail('not_public');
      };
      if (status === 401 || status === 403 || status === 407 || confidential(headers)) rejectHeaders();
      if (status === 404 || status === 410) return { status, headers, transient: issuedCookie };
      // An anonymous 200 may set a cookie without requiring it. Never replay it or reuse the response.
      // Keep crawls, managed APIs, redirects and revalidation outside this one-off exception.
      if (issuedCookie && !(oneOff && !old && status === 200 && (type === 'page' || type === 'robots') &&
          !/\*/.test(headers.vary || ''))) rejectHeaders();
      if (transfers.has(status) || status === 304) return { status, headers };
      if (status !== 200) fail('unavailable');
      if (reply.raw.length > limit) fail('too_large');
      const body = await interruptible(unpack(reply, Math.min(inflated, 100 * MiB - this.bytes)), ac.signal);
      this.bytes += body.bytes;
      check();
      const excerptAllowed = cacheable(headers) && (!issuedCookie || publicPreferences(headers, cookies));
      return { status, headers, ...body, transient: issuedCookie, excerptAllowed };
    } catch (err) {
      outcome = this.signal.aborted && this.signal.reason !== 'timeout' ? 'cancelled' :
        ac.signal.aborted || this.now() >= until ? 'timeout' :
        err instanceof SearchFault ? err.message : 'unavailable';
      check();
      diagnostic = diagnosticOf(err);
      if (err instanceof SearchFault) throw err;
      fail('unavailable');
    } finally {
      finish?.(outcome, received, diagnostic);
      clearTimeout(timer);
      this.signal.removeEventListener('abort', abort);
    }
  }

  async robots(u, previous, oneOff) {
    if (this.rules) return this.rules;
    if (previous?.rules?.until > this.now()) {
      this.rules = previous.rules;
      return this.rules;
    }
    let file = new URL('/robots.txt', u);
    for (let i = 0; i <= 5; i++) {
      const result = await this.get(file, 'robots', null, oneOff);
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
      this.rules.until = result.transient ? 0 : expiry(result.headers, this.now());
      return this.rules;
    }
    fail('robots_unavailable');
  }

  async page(value, type = 'page', previous = null, latest = false, { oneOff = false } = {}) {
    const first = pageUrl(value);
    first.hash = '';
    if (first.hostname !== this.host || !first.pathname.startsWith(this.path)) fail('url_denied');
    const rules = await this.robots(first, latest ? null : previous, oneOff);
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
      const reply = await this.get(u, type, old, oneOff);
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
      const storable = !reply.transient && cacheable(reply.headers);
      if (!storable) this.library?.revoke(u.href);
      const excerptAllowed = reply.excerptAllowed && (!reply.transient || redirects.length === 0);
      if (this.readAudit && !excerptAllowed) {
        // Report the applied rule, never a header value or the presence of a cookie.
        this.readAudit.rule = noStore(reply.headers) ? 'no_store' : !supportedVary(reply.headers) ? 'vary' : 'response_policy';
      }
      return {
        ...reply, url: u.href, requested: first.href, redirects, rules, fetched: now, checked: now, excerptAllowed,
        until: storable ? expiry(reply.headers, now) : 0, storable,
      };
    }
    fail('redirect_denied');
  }

  async bibliography(q) {
    return this.searchJson(bibliographic(q));
  }

  async searchJson(u, { withPolicy = false } = {}) {
    const r = await this.get(u, 'api');
    if (transfers.has(r.status)) fail('redirect_denied');
    if (r.status !== 200 || !/^application\/(?:[\w.-]+\+)?json$/i.test(r.contentType)) fail('invalid_document');
    let data;
    try { data = JSON.parse(r.text); } catch { fail('invalid_document'); }
    if (!withPolicy) return data;
    const tag = r.headers['x-robots-tag'] || '';
    const policy = textPolicy(tag);
    const tagAllows = policy.shareLimit > 0 && !/\bmax-snippet\s*:\s*(?!-1\b)\S/i.test(tag);
    const excerptsAllowed = r.excerptAllowed && tagAllows;
    // The host supplies this list only for the standard index. Never inspect snippets for diagnostics.
    if (!excerptsAllowed && this.excerptRules) {
      if (noStore(r.headers)) this.excerptRules.push('no_store');
      if (!supportedVary(r.headers)) this.excerptRules.push('vary');
      if (!tagAllows) {
        this.excerptRules.push('robots_tag');
        this.excerptTagRules = excerptTagRules(tag, policy);
      }
    }
    return { data, excerptsAllowed };
  }
}
