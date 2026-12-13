// Static HTTPS only. Adapted from the user's web-reader getOnce/decodeBody; never consult a browser profile.
import dns from 'node:dns';
import https from 'node:https';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import { SearchFault, fail, MiB, publicAddress } from './policy.js';

const inflate = { gzip: promisify(zlib.gunzip), deflate: promisify(zlib.inflate), br: promisify(zlib.brotliDecompress) };
const retryUntil = (header, now) => {
  const value = String(header ?? '').trim();
  // Never shorten a valid provider delay or convert unbounded seconds into a timer.
  if (/^\d+$/.test(value)) return Math.min(Number.MAX_SAFE_INTEGER, now + Number(value) * 1000);
  const stamp = /^[a-z]{3,9}, \d{2}(?: [a-z]{3} \d{4}|-[a-z]{3}-\d{2}) \d{2}:\d{2}:\d{2} GMT$/i.test(value);
  const legacy = /^[a-z]{3} [a-z]{3} [ \d]\d \d{2}:\d{2}:\d{2} \d{4}$/i.test(value);
  if (stamp || legacy) {
    const when = Date.parse(legacy ? value + ' GMT' : value);
    if (Number.isFinite(when)) return Math.max(now, when);
  }
  return now + 60000;
};

export function resolveTarget(records) {
  if (!records.length || records.some((r) => !publicAddress(r.address))) fail('url_denied');
  return records.find((r) => r.family === 4) || records[0];
}

export function pinnedGet(u, { signal, limit, type, validators, check }) {
  return new Promise((resolve, reject) => {
    let pinned = null, connectTimer;
    if (u.protocol !== 'https:' || u.port || u.username || u.password) fail('url_denied');
    const lookup = (host, options, cb) => {
      if (host !== u.hostname) return cb(new SearchFault('url_denied'));
      dns.lookup(host, { all: true, verbatim: true }, (err, addresses) => {
        if (err || signal.aborted) return cb(new SearchFault('unavailable'));
        try {
          check();
          pinned = resolveTarget(addresses);
        } catch (e) { return cb(e); }
        if (options?.all) cb(null, [pinned]);
        else cb(null, pinned.address, pinned.family);
      });
    };
    const req = https.request(u, {
      method: 'GET', agent: false, lookup, signal, servername: u.hostname,
      rejectUnauthorized: true, maxHeaderSize: 32768,
      headers: {
        'user-agent': 'CrunchSearch/1.0', 'accept-encoding': 'gzip, deflate, br',
        accept: type === 'api' ? 'application/json' : type === 'robots' ? 'text/plain' : 'text/markdown, text/html;q=0.9, text/plain;q=0.8, application/xml;q=0.5',
        ...validators,
      },
    }, (res) => {
      if (!pinned || res.socket.remoteAddress !== pinned.address) {
        res.destroy();
        return reject(new SearchFault('url_denied'));
      }
      const chunks = [];
      let size = 0;
      res.on('data', (chunk) => {
        size += chunk.length;
        if (size > limit) return res.destroy(new SearchFault('too_large'));
        chunks.push(chunk);
      });
      res.on('error', reject);
      res.on('aborted', () => reject(new SearchFault(size > limit ? 'too_large' : 'unavailable')));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, raw: Buffer.concat(chunks) }));
    });
    connectTimer = setTimeout(() => req.destroy(new SearchFault('timeout')), 5000);
    req.on('socket', (socket) => socket.once('secureConnect', () => {
      clearTimeout(connectTimer);
      // Do not release the path, validators or query before TLS, address and live permission checks.
      try {
        check();
        if (signal.aborted) fail('cancelled');
        if (!socket.authorized || !pinned || socket.remoteAddress !== pinned.address) fail('url_denied');
        req.end();
      } catch (e) { req.destroy(e); }
    }));
    req.on('close', () => clearTimeout(connectTimer));
    req.on('error', reject);
  });
}

// The default limiter is shared across sessions, but responses and connections never are.
export class SiteQueue {
  constructor(now = Date.now, pause = sleep) {
    this.now = now;
    this.pause = pause;
    this.sites = new Map();
    this.cooldowns = new Map();
    this.active = 0;
  }

  retryAt(host) {
    const until = this.cooldowns.get(host);
    return until > this.now() ? until : null;
  }

  async run(site, delay, signal, check, operation, host = site) {
    if (this.cooldowns.size >= 1024) {
      for (const [key, until] of this.cooldowns) if (until <= this.now()) this.cooldowns.delete(key);
      if (this.cooldowns.size >= 1024 && !this.cooldowns.has(host)) fail('busy');
    }
    if (this.sites.size >= 1024) {
      for (const [key, state] of this.sites) if (!state.busy && state.after <= this.now()) this.sites.delete(key);
      if (this.sites.size >= 1024 && !this.sites.has(site)) fail('busy');
    }
    for (;;) {
      check();
      // Shared site spacing still applies. A 429 on one host must not suspend every sibling under co.jp.
      if (this.retryAt(host)) fail('rate_limited');
      this.cooldowns.delete(host);
      const state = this.sites.get(site) || { busy: false, after: 0, last: -Infinity };
      const wait = Math.max(state.after, state.last + delay) - this.now();
      if (!state.busy && this.active < 8 && wait <= 0) {
        state.busy = true;
        state.last = this.now();
        state.after = state.last + delay;
        this.sites.set(site, state);
        this.active++;
        try {
          const reply = await operation();
          if (reply.status === 429 || reply.status === 503) {
            this.cooldowns.set(host, retryUntil(reply.headers['retry-after'], this.now()));
            fail('rate_limited');
          }
          return reply;
        } finally {
          this.active--;
          state.busy = false;
        }
      }
      if (wait > 30000) fail('rate_limited');
      await this.pause(Math.max(10, Math.min(250, wait || 10)), undefined, { signal });
    }
  }
}

export const siteQueue = new SiteQueue();

export async function unpack(response, limit) {
  let raw = response.raw;
  const coding = String(response.headers['content-encoding'] || 'identity').toLowerCase();
  if (coding !== 'identity') {
    if (!Object.hasOwn(inflate, coding)) fail('invalid_document');
    try { raw = await inflate[coding](raw, { maxOutputLength: limit }); }
    catch { fail('too_large'); }
  }
  if (raw.length > limit) fail('too_large');
  const type = String(response.headers['content-type'] || '');
  const detected = raw.subarray(0, 1024).toString('latin1').match(/<meta\s[^>]*charset\s*=\s*["']?([\w.:-]+)/i);
  const cs = raw[0] === 239 && raw[1] === 187 && raw[2] === 191 ? 'utf-8' :
    /charset\s*=\s*["']?([\w.:-]+)/i.exec(type)?.[1] || detected?.[1] || 'utf-8';
  let text;
  try { text = new TextDecoder(cs, { fatal: true }).decode(raw); } catch { fail('invalid_document'); }
  if (text.includes('\0')) fail('invalid_document');
  return { text, bytes: raw.length, contentType: type.split(';')[0].trim().toLowerCase() };
}

export function limits(type) {
  if (type === 'robots') return [512 * 1024, 512 * 1024];
  if (type === 'api') return [MiB, MiB];
  if (type === 'full') return [20 * MiB, 50 * MiB];
  return [5 * MiB, 15 * MiB];
}
