// Explicit, volatile session retention. No files in the workspace, profile or scratch directory.
import { COLLECTION_TTL, MiB, fail } from './policy.js';
import { findIn, openIn } from './local.js';

export class Library {
  constructor(pool, now = Date.now) {
    this.pool = pool;
    this.now = now;
    this.entries = new Map();
    this.bytes = 0;
  }

  drop(key) {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.entries.delete(key);
    this.bytes -= entry.bytes;
    this.pool.bytes -= entry.bytes;
    clearTimeout(entry.timer);
  }

  purge() {
    for (const [key, entry] of this.entries) if (entry.expires <= this.now()) this.drop(key);
  }

  clear() {
    for (const k of this.entries.keys()) this.drop(k);
  }

  revoke(url) {
    for (const [key, entry] of this.entries) if (entry.c.docs.some((d) => d.url === url || d.requested === url)) this.drop(key);
  }

  applyRobots(origin, rules) {
    for (const [key, entry] of this.entries) {
      if (entry.c.docs.some((doc) => {
        const u = new URL(doc.url);
        return u.origin === origin && !rules.allows(u);
      })) this.drop(key);
    }
  }

  previous(url) {
    this.purge();
    let match = null;
    for (const entry of this.entries.values()) if (entry.cache?.url === url) match = entry.cache;
    return match;
  }

  reuse(cache) {
    this.purge();
    for (const entry of this.entries.values()) {
      if (entry.cache?.doc.id !== cache.doc.id) continue;
      // A fresh hit or 304 retains its original references, quota and deletion deadline.
      entry.cache = cache;
      entry.c.docs[0].checked = cache.checked;
      return entry.c;
    }
    return null;
  }

  retain(c, cache) {
    this.purge();
    const bytes = c.bytes + (cache ? 1024 * 1024 + cache.doc.markdown.length * 2 : 0);
    if (this.entries.size >= 64 || this.bytes + bytes > 64 * MiB || this.pool.bytes + bytes > 1024 * MiB) fail('quota_exceeded');
    const timer = setTimeout(() => this.drop(c.id), COLLECTION_TTL);
    timer.unref();
    this.entries.set(c.id, { c, bytes, cache, timer, expires: this.now() + COLLECTION_TTL });
    this.bytes += bytes;
    this.pool.bytes += bytes;
  }

  list() {
    this.purge();
    return [...this.entries.values()].reverse().map(({ c, expires }) => ({
      collection: c.id, url: c.docs[0].url, documents: c.docs.length, expires, fetched: c.docs[0].fetched,
    }));
  }

  lookup(name, args) {
    this.purge();
    if (name === 'find') {
      const entry = this.entries.get(args.collection);
      if (!entry) fail('reference_unavailable');
      return findIn(entry.c, args);
    }
    for (const { c } of this.entries.values()) {
      if (c.docs.some((doc) => doc.id === args.ref.split('.')[0])) return openIn(c, args.ref, args.context);
    }
    fail('reference_unavailable');
  }
}
