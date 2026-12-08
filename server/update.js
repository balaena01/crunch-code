// New versions of Crunch Code (docs/guide/start.md; what it sends: docs/guide/privacy.md).
// The server reads https://crunchcode.app/latest.json a minute after it starts and then every 24 hours: the server,
// once, not each page. It sends only the request for that file, with a User-Agent that is the same for every
// version and every user, and no cookie, id, version or setting. When the file names a version newer than
// package.json's, every page hears it ({ type: 'update', update: view() }) and shows a bar at the top; "don't tell
// me about this version" hides the bar until a newer one comes out.
//   on / off:  OPTIONS → DATA (saved in <data folder>/update.json). CRUNCH_UPDATE_CHECK=off (or 0) turns it off,
//              any other value on; either way the switch is locked
//   CRUNCH_UPDATE_URL: read another file (tests: a fake on this computer). A test server (CRUNCH_PROVIDER=mock)
//              reads nothing unless CRUNCH_UPDATE_URL is set
//   a failed read: one line in the server's log, then the next round
// latest.json (written by scripts/release.mjs):
//   { "version": "0.2.0", "date": "2026-12-05", "notes": { "ja": ["…"], "en": ["…"] }, "url": "https://…" }
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { envOf, envKey } from './env.js';
import { keyed } from './i18n.js';

export const UPDATE_URL = 'https://crunchcode.app/latest.json';
const FIRST = 60 * 1000;
const EVERY = 24 * 60 * 60 * 1000;
const TIMEOUT = 10000;
const MAX_BYTES = 64 * 1024;
const UA = 'crunch-code';
const OFF = /^(off|0|false|no)$/i;

// "1.2.3" or "1.2.3-beta.1" (a "v" in front is allowed) → its parts, or null
const SEMVER = /^v?(\d{1,6})\.(\d{1,6})\.(\d{1,6})(?:-([0-9A-Za-z.-]{1,40}))?$/;
const parse = (v) => {
  const m = SEMVER.exec(String(v == null ? '' : v).trim());
  return m ? { nums: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] || '' } : null;
};
export const cleanVersion = (v) => {
  const p = parse(v);
  return p ? `${p.nums.join('.')}${p.pre ? `-${p.pre}` : ''}` : null;
};
// > 0: a is newer than b; 0: the same; < 0: older; null: one of them is not a version. A pre-release ("-beta.1")
// comes before the release of the same numbers
export function compareVersions(a, b) {
  const x = parse(a);
  const y = parse(b);
  if (!x || !y) return null;
  for (let i = 0; i < 3; i++) if (x.nums[i] !== y.nums[i]) return x.nums[i] - y.nums[i];
  if (x.pre === y.pre) return 0;
  if (!x.pre) return 1;
  if (!y.pre) return -1;
  return x.pre.localeCompare(y.pre, 'en', { numeric: true });
}

// the file's text → { version, date, notes: { ja: [lines], en: [lines] }, url }. Only https links; short lines
export function readLatest(text) {
  const j = JSON.parse(text);
  const version = j && cleanVersion(j.version);
  if (!version) throw new Error('no version in the file');
  const lines = (v) => (Array.isArray(v) ? v : typeof v === 'string' ? v.split('\n') : []).map((x) => String(x).trim()).filter(Boolean).slice(0, 12).map((x) => x.slice(0, 300));
  const notes = j.notes || {};
  return {
    version,
    date: typeof j.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(j.date) ? j.date : null,
    notes: { ja: lines(notes.ja), en: lines(notes.en) },
    url: typeof j.url === 'string' && /^https:\/\/[^\s"'<>]{1,300}$/.test(j.url) ? j.url : null,
  };
}

// GET the file: 10 s at most, 64 KB at most, up to 3 redirects (never from https to http)
function get(url, hops = 0) {
  return new Promise((resolve, reject) => {
    let u;
    try {
      u = new URL(url);
    } catch {
      reject(new Error('not a URL'));
      return;
    }
    const lib = u.protocol === 'https:' ? https : u.protocol === 'http:' ? http : null;
    if (!lib) {
      reject(new Error('not http or https'));
      return;
    }
    const req = lib.get(u, { headers: { 'User-Agent': UA, Accept: 'application/json' }, timeout: TIMEOUT }, (res) => {
      const loc = res.headers.location;
      if (res.statusCode >= 300 && res.statusCode < 400 && loc && hops < 3) {
        res.resume();
        const next = new URL(loc, u);
        if (u.protocol === 'https:' && next.protocol !== 'https:') reject(new Error('redirected away from https'));
        else resolve(get(next.href, hops + 1));
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`HTTP ${res.statusCode}`));
        return;
      }
      const parts = [];
      let size = 0;
      res.on('data', (c) => {
        size += c.length;
        if (size > MAX_BYTES) req.destroy(new Error('the file is too big'));
        else parts.push(c);
      });
      res.on('end', () => resolve(Buffer.concat(parts)));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('no answer in 10 s')));
    req.on('error', reject);
  });
}

export class UpdateCheck {
  // file: <data folder>/update.json; version: package.json's; root: the Crunch Code folder (where to git pull);
  // tell(ev): to every page; log(line): the server's log
  constructor({ file, version, root = '', tell = () => {}, log = (line) => console.log(line) }) {
    Object.assign(this, { file, current: cleanVersion(version) || String(version || ''), root, tell, log });
    this.state = this.load();
    this.timer = null;
    this.busy = null;
    this.failed = null; // the last read that failed: { at, why } (memory only)
  }

  load() {
    try {
      const s = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      return s && typeof s === 'object' ? s : {};
    } catch {
      return {};
    }
  }

  save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2));
      fs.renameSync(tmp, this.file);
    } catch {
      /* not saved: it is asked again next time */
    }
  }

  get url() {
    return envOf('UPDATE_URL') || UPDATE_URL;
  }

  get locked() {
    return envOf('UPDATE_CHECK') !== undefined ? envKey('UPDATE_CHECK') : null;
  }

  get on() {
    const e = envOf('UPDATE_CHECK');
    if (e !== undefined) return !OFF.test(e.trim());
    return this.state.on !== false;
  }

  // on, and not a test server that named no file of its own
  get allowed() {
    return this.on && !(envOf('PROVIDER') === 'mock' && !envOf('UPDATE_URL'));
  }

  view() {
    const latest = this.state.latest && cleanVersion(this.state.latest.version) ? this.state.latest : null;
    const newer = !!latest && compareVersions(latest.version, this.current) > 0;
    return {
      on: this.on,
      locked: this.locked,
      current: this.current,
      latest,
      newer,
      skipped: this.state.skipped || null,
      // the bar at the top: a newer version, checking on, and not hidden for this version
      show: newer && this.on && this.state.skipped !== latest.version,
      checkedAt: this.state.checkedAt || null,
      failed: this.failed,
      root: this.root,
      mode: envOf('SUPERVISOR') === 'desktop' ? 'desktop' : 'git',
    };
  }

  // read the file now (OPTIONS → DATA's "check now", the rounds). Nothing is read while off
  check() {
    if (!this.allowed) return Promise.resolve(this.view());
    if (this.busy) return this.busy;
    this.busy = (async () => {
      try {
        this.state.latest = readLatest((await get(this.url)).toString('utf8'));
        this.state.checkedAt = Date.now();
        this.failed = null;
        this.save();
      } catch (err) {
        this.failed = { at: Date.now(), why: String((err && err.message) || err).slice(0, 120) };
        this.log(`  ▶ update check: ${this.failed.why} (the next check in 24 h)`);
      } finally {
        this.busy = null;
      }
      const v = this.view();
      this.tell({ type: 'update', update: v });
      return v;
    })();
    return this.busy;
  }

  // { on } (OPTIONS → DATA), { skip: version | null } (the bar's "don't tell me about this version")
  set({ on, skip } = {}) {
    if (on !== undefined) {
      if (this.locked) throw keyed('err.updateLocked', { name: this.locked });
      this.state.on = on === true;
    }
    if (skip !== undefined) this.state.skipped = skip === null ? null : cleanVersion(skip);
    this.save();
    const v = this.view();
    this.tell({ type: 'update', update: v });
    // turned on after a day or more without a check: check now
    if (on === true && (!this.state.checkedAt || Date.now() - this.state.checkedAt > EVERY)) this.check().catch(() => {});
    return v;
  }

  // the rounds: a minute after the start, then every 24 hours (tests: CRUNCH_TEST_HOOKS=1 +
  // CRUNCH_TEST_UPDATE_FIRST in ms moves the first one). on is asked before each round, so OPTIONS needs no restart
  start({ first = FIRST, every = EVERY } = {}) {
    const testFirst = process.env.CRUNCH_TEST_HOOKS === '1' ? Number(process.env.CRUNCH_TEST_UPDATE_FIRST) || 0 : 0;
    const round = async () => {
      await this.check().catch(() => {});
      this.timer = setTimeout(round, every);
      if (this.timer.unref) this.timer.unref();
    };
    this.timer = setTimeout(round, testFirst > 0 ? testFirst : first);
    if (this.timer.unref) this.timer.unref();
    return { stop: () => clearTimeout(this.timer) };
  }
}
