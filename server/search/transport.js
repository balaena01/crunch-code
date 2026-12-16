// Static HTTP/HTTPS GET transport with timeouts, byte limits, and compression decoding. Never stores or sends cookies.
import http from 'node:http';
import https from 'node:https';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import { SearchFault, fail, MiB } from './policy.js';

const inflate = { gzip: promisify(zlib.gunzip), deflate: promisify(zlib.inflate), br: promisify(zlib.brotliDecompress) };
const retryUntil = (header, now) => {
  const value = String(header ?? '').trim();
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
  if (!records.length) fail('unavailable', 'network');
  return records.find((r) => r.family === 4) || records[0];
}

export function pinnedGet(u, { signal, limit, type, validators, check, interactive = false }) {
  return new Promise((resolve, reject) => {
    let socket, response, connectTimer, idleTimer, done = false;
    if (u.protocol !== 'http:' && u.protocol !== 'https:') fail('url_denied');
    if (signal.aborted) fail('cancelled');
    const isHttps = u.protocol === 'https:';
    const readyEvent = isHttps ? 'secureConnect' : 'connect';
    const finish = (err, value) => {
      if (done) return;
      done = true;
      clearTimeout(connectTimer);
      clearTimeout(idleTimer);
      socket?.removeListener(readyEvent, ready);
      signal.removeEventListener('abort', cancel);
      if (err) reject(err);
      else resolve(value);
    };
    const stop = (err, value) => {
      if (done) return;
      finish(err, value);
      if (!req.destroyed) req.destroy();
      if (response && !response.destroyed) response.destroy();
    };
    const cancel = () => stop(new SearchFault('cancelled'));
    const timeout = () => stop(new SearchFault('timeout', 'deadline'));
    const closed = () => stop(new SearchFault('unavailable', 'network'));
    const ready = () => {
      clearTimeout(connectTimer);
      try {
        check();
        if (done || signal.aborted || req.destroyed) return cancel();
        if (isHttps && !socket.authorized) fail('unavailable', 'network');
        req.end();
      } catch (e) { stop(e); }
    };
    const mod = isHttps ? https : http;
    const req = mod.request(u, {
      method: 'GET', agent: false, signal,
      ...(isHttps ? { servername: u.hostname, rejectUnauthorized: true } : {}),
      maxHeaderSize: 32768,
      headers: {
        'user-agent': 'CrunchSearch/1.0 (+https://github.com/balaena01/crunch-code)',
        'accept-encoding': 'gzip, deflate, br',
        accept: type === 'api' ? 'application/json' : 'text/markdown, text/html;q=0.9, text/plain;q=0.8, application/xml;q=0.5',
        ...validators,
      },
    }, (res) => {
      if (done) return res.destroy();
      response = res;
      res.on('error', (err) => stop(err));
      res.once('close', closed);
      if ([401, 403, 407, 429, 503].includes(res.statusCode)) {
        return stop(null, { status: res.statusCode, headers: res.headers, raw: Buffer.alloc(0) });
      }
      const chunks = [];
      let size = 0;
      res.on('data', (chunk) => {
        if (done || !chunk.length) return;
        size += chunk.length;
        if (size > limit) return stop(new SearchFault('too_large', 'size'));
        if (interactive) {
          if (idleTimer) idleTimer.refresh();
          else idleTimer = setTimeout(timeout, 15000);
        }
        chunks.push(chunk);
      });
      res.once('aborted', closed);
      res.once('end', () => {
        if (res.complete === false) return closed();
        if (!done) finish(null, { status: res.statusCode, headers: res.headers, raw: Buffer.concat(chunks) });
      });
    });
    connectTimer = setTimeout(timeout, interactive ? 10000 : 5000);
    req.once('socket', (s) => {
      socket = s;
      if (!done) socket.once(readyEvent, ready);
    });
    req.once('close', closed);
    req.on('error', (err) => stop(err));
    signal.addEventListener('abort', cancel, { once: true });
    if (signal.aborted) cancel();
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
      if (this.retryAt(host)) fail('rate_limited', 'cooldown');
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
            fail('rate_limited', reply.status === 429 ? 'http_429' : 'http_5xx');
          }
          return reply;
        } finally {
          this.active--;
          state.busy = false;
        }
      }
      if (wait > 30000) fail('rate_limited', 'cooldown');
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
  if (type === 'api') return [MiB, MiB];
  if (type === 'full') return [20 * MiB, 50 * MiB];
  return [5 * MiB, 15 * MiB];
}
