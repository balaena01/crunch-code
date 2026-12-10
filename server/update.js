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
//   { "version": "0.2.0", "date": "2026-12-05", "notes": { "ja": ["…"], "en": ["…"] }, "url": "https://…",
//     "desktop": { "win32_x64": { "url": "https://github.com/balaena01/crunch-code/releases/download/…/*.exe", "sha256": "<64 hex>" } } }
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { envOf, envKey } from './env.js';
import { keyed } from './i18n.js';
import { makeDownloader, scrub } from './release-fetch.js';
import { fromRestart } from './restart.js';

export const UPDATE_URL = 'https://crunchcode.app/latest.json';
export const DESKTOP_RELEASE_REPO = 'balaena01/crunch-code';
const FIRST = 60 * 1000;
const EVERY = 24 * 60 * 60 * 1000;
const TIMEOUT = 10000;
const MAX_BYTES = 64 * 1024;
const MAX_INSTALLER_BYTES = 512 * 1024 * 1024;
const UA = 'crunch-code';
const OFF = /^(off|0|false|no)$/i;
const SHA256_RE = /^[0-9a-f]{64}$/i;
const PLATFORM_KEY_RE = /^[a-z0-9]{2,12}_[a-z0-9]{2,12}$/;
const GH_DOWNLOAD_RE = /^\/balaena01\/crunch-code\/releases\/download\/([^/]+)\/([^/]+\.exe)$/i;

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

export const cleanSha256 = (v) => {
  const s = String(v == null ? '' : v).trim();
  return SHA256_RE.test(s) ? s.toLowerCase() : null;
};

export function isLoopbackUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || ''));
    const h = u.hostname.toLowerCase();
    return h === '127.0.0.1' || h === 'localhost' || h === '::1' || h === '[::1]';
  } catch {
    return false;
  }
}

const safeSegment = (s) => {
  if (!s || s === '.' || s === '..' || s.includes('..') || /[\\/\x00-\x1f]/.test(s)) return null;
  return s;
};

// Strict allowlist for desktop installer URLs:
//   - Production: HTTPS only, github.com/balaena01/crunch-code/releases/download/<tag>/<file>.exe, no credentials/query/hash.
//   - Tests (allowLoopback): loopback http(s)://127.0.0.1:<port>/.../*.exe.
export function parseInstallerUrl(rawUrl, { allowLoopback = false } = {}) {
  const s = String(rawUrl || '').trim();
  if (!s || s.length > 500 || /\s/.test(s)) return null;
  let u;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if (u.username || u.password || u.search || u.hash) return null;
  const host = u.hostname.toLowerCase();
  if (u.protocol === 'https:' && host === 'github.com') {
    const m = GH_DOWNLOAD_RE.exec(u.pathname);
    if (!m) return null;
    let tag;
    let name;
    try {
      tag = safeSegment(decodeURIComponent(m[1]));
      name = safeSegment(decodeURIComponent(m[2]));
    } catch {
      return null;
    }
    if (!tag || !name || !/\.exe$/i.test(name)) return null;
    return { url: u.href, repo: DESKTOP_RELEASE_REPO, tag, name, loopback: false };
  }
  if (allowLoopback && (u.protocol === 'http:' || u.protocol === 'https:') && isLoopbackUrl(u.href)) {
    let decoded;
    try {
      decoded = decodeURIComponent(u.pathname);
    } catch {
      return null;
    }
    if (!/\.exe$/i.test(decoded) || decoded.includes('..') || /[\x00-\x1f\\]/.test(decoded)) return null;
    const name = safeSegment(path.posix.basename(decoded));
    if (!name) return null;
    return { url: u.href, repo: null, tag: null, name, loopback: true };
  }
  return null;
}

export function parseInstallerEntry(entry, { allowLoopback = false } = {}) {
  if (!entry || typeof entry !== 'object') return null;
  const parsed = parseInstallerUrl(entry.url, { allowLoopback });
  const sha256 = cleanSha256(entry.sha256);
  if (!parsed || !sha256) return null;
  const rawSize = Number(entry.size);
  const size = Number.isInteger(rawSize) && rawSize > 0 && rawSize <= MAX_INSTALLER_BYTES ? rawSize : null;
  return { url: parsed.url, sha256, ...(size ? { size } : {}) };
}

// the file's text → { version, date, notes: { ja: [lines], en: [lines] }, url, desktop }. Only https links; short lines
export function readLatest(text, { allowLoopback = false } = {}) {
  const j = JSON.parse(text);
  const version = j && cleanVersion(j.version);
  if (!version) throw new Error('no version in the file');
  const lines = (v) => (Array.isArray(v) ? v : typeof v === 'string' ? v.split('\n') : []).map((x) => String(x).trim()).filter(Boolean).slice(0, 12).map((x) => x.slice(0, 300));
  const notes = j.notes || {};
  let desktop = null;
  if (j.desktop && typeof j.desktop === 'object' && !Array.isArray(j.desktop)) {
    const out = {};
    for (const [k, val] of Object.entries(j.desktop)) {
      if (!PLATFORM_KEY_RE.test(k)) continue;
      const clean = parseInstallerEntry(val, { allowLoopback });
      if (clean) out[k] = clean;
    }
    if (Object.keys(out).length) desktop = out;
  }
  return {
    version,
    date: typeof j.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(j.date) ? j.date : null,
    notes: { ja: lines(notes.ja), en: lines(notes.en) },
    url: typeof j.url === 'string' && /^https:\/\/[^\s"'<>]{1,300}$/.test(j.url) ? j.url : null,
    desktop,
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
  constructor({ file, version, root = '', tell = () => {}, log = (line) => console.log(line), platform = process.platform, arch = process.arch, download = null } = {}) {
    Object.assign(this, { file, current: cleanVersion(version) || String(version || ''), root, tell, log, platform, arch });
    this.state = this.load();
    this.timer = null;
    this.busy = null;
    this.failed = null; // the last read that failed: { at, why } (memory only)
    this.installState = null; // in-app desktop update progress (memory only)
    this.installTimer = null;
    this._download = download || makeDownloader({ userAgent: 'crunch-code-update', maxBytes: MAX_INSTALLER_BYTES });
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

  get mode() {
    return envOf('SUPERVISOR') === 'desktop' ? 'desktop' : 'git';
  }

  get platformKey() {
    return `${this.platform}_${this.arch}`;
  }

  get dataDir() {
    return path.dirname(this.file);
  }

  get allowLoopbackInstaller() {
    return isLoopbackUrl(this.url) || process.env.CRUNCH_TEST_HOOKS === '1';
  }

  installerForCurrent() {
    if (this.mode !== 'desktop') return null;
    const latest = this.state.latest && cleanVersion(this.state.latest.version) ? this.state.latest : null;
    if (!latest || compareVersions(latest.version, this.current) <= 0) return null;
    const raw = latest.desktop && latest.desktop[this.platformKey];
    if (!raw) return null;
    const allowLoopback = this.allowLoopbackInstaller;
    const parsed = parseInstallerUrl(raw.url, { allowLoopback });
    const sha256 = cleanSha256(raw.sha256);
    if (!parsed || !sha256) return null;
    const rawSize = Number(raw.size);
    const size = Number.isInteger(rawSize) && rawSize > 0 && rawSize <= MAX_INSTALLER_BYTES ? rawSize : null;
    return {
      version: latest.version,
      url: parsed.url,
      sha256,
      size,
      repo: parsed.repo,
      tag: parsed.tag,
      name: parsed.name,
      loopback: parsed.loopback,
    };
  }

  installView() {
    const st = this.installState;
    if (!st) return null;
    return {
      phase: st.phase,
      version: st.version,
      when: st.when,
      since: st.since,
      ...(st.runningCount ? { runningCount: st.runningCount, running: st.running || [] } : {}),
      ...(st.why || st.whyKey ? { why: st.why || '', whyKey: st.whyKey || '' } : {}),
    };
  }

  view() {
    const latest = this.state.latest && cleanVersion(this.state.latest.version) ? this.state.latest : null;
    const newer = !!latest && compareVersions(latest.version, this.current) > 0;
    const inst = this.installerForCurrent();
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
      mode: this.mode,
      platform: this.platformKey,
      installer: inst ? { version: inst.version, url: inst.url, sha256: inst.sha256, ...(inst.size ? { size: inst.size } : {}) } : null,
      canInstall: !!inst,
      install: this.installView(),
    };
  }

  // read the file now (OPTIONS → DATA's "check now", the rounds). Nothing is read while off
  check() {
    if (!this.allowed) return Promise.resolve(this.view());
    if (this.busy) return this.busy;
    this.busy = (async () => {
      try {
        this.state.latest = readLatest((await get(this.url)).toString('utf8'), { allowLoopback: this.allowLoopbackInstaller });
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

  // Desktop in-app update: download installer over HTTPS from allowlisted host, strictly verify SHA-256,
  // wait for running turns if when === 'idle', then hand the verified path to the Tauri supervisor.
  install({ when = 'idle', runningCount = () => 0, runningList = () => [] } = {}) {
    if (!['idle', 'now'].includes(when)) throw Object.assign(keyed('err.update.when'), { status: 400 });
    if (this.mode !== 'desktop') throw Object.assign(keyed('err.update.notDesktop'), { status: 400 });
    const pkg = this.installerForCurrent();
    if (!pkg) throw Object.assign(keyed('err.update.noInstaller'), { status: 400 });

    const cur = this.installState;
    if (cur && cur.phase === 'waiting' && when === 'now' && cur.verifiedPath) {
      clearTimeout(this.installTimer);
      cur.when = 'now';
      this._launchVerifiedInstaller(cur);
      return this.view();
    }
    if (cur && ['downloading', 'verifying', 'waiting', 'launching'].includes(cur.phase)) {
      throw Object.assign(keyed('err.update.busy'), { status: 409 });
    }

    clearTimeout(this.installTimer);
    const st = {
      phase: 'downloading',
      version: pkg.version,
      when,
      since: Date.now(),
      sha256: pkg.sha256,
      verifiedPath: null,
      runningCount: 0,
      running: [],
      why: '',
      whyKey: '',
      cancelled: false,
    };
    this.installState = st;
    this.tell({ type: 'update', update: this.view() });
    this._runInstall(st, pkg, { runningCount, runningList });
    return this.view();
  }

  cancelInstall() {
    const st = this.installState;
    if (!st || st.phase === 'launching') return { cancelled: false, view: this.view() };
    st.cancelled = true;
    clearTimeout(this.installTimer);
    this.installState = null;
    const v = this.view();
    this.tell({ type: 'update', update: v });
    return { cancelled: true, view: v };
  }

  async _runInstall(st, pkg, { runningCount, runningList }) {
    const fail = (whyKey, why = '') => {
      if (st.cancelled || this.installState !== st) return;
      clearTimeout(this.installTimer);
      st.phase = 'failed';
      st.whyKey = whyKey;
      st.why = scrub(why, [pkg.name, pkg.tag || '']).slice(0, 200);
      this.log(`  ✗ desktop update v${pkg.version} failed (${whyKey}): ${st.why || 'aborted'}`);
      this.tell({ type: 'update', update: this.view() });
    };

    let bytes;
    try {
      bytes = await this._download(pkg.url, {
        repo: pkg.repo,
        tag: pkg.tag,
        name: pkg.name,
        gh: !pkg.loopback && !!pkg.repo && !!pkg.tag,
      });
    } catch (err) {
      return fail('download', (err && err.message) || err);
    }
    if (st.cancelled || this.installState !== st) return;

    if (!Buffer.isBuffer(bytes) || bytes.length === 0 || bytes.length > MAX_INSTALLER_BYTES) {
      return fail('download', 'installer file size is out of bounds');
    }

    st.phase = 'verifying';
    this.tell({ type: 'update', update: this.view() });

    const actualBuf = crypto.createHash('sha256').update(bytes).digest();
    const expectedBuf = Buffer.from(pkg.sha256, 'hex');
    if (actualBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) {
      return fail('hashMismatch', `SHA-256 mismatch for ${pkg.name}`);
    }
    if (st.cancelled || this.installState !== st) return;

    let destPath;
    try {
      const updatesDir = path.join(this.dataDir, 'updates');
      fs.mkdirSync(updatesDir, { recursive: true });
      for (const f of fs.readdirSync(updatesDir)) {
        if (/\.(exe|tmp)$/i.test(f)) {
          try {
            fs.rmSync(path.join(updatesDir, f), { force: true });
          } catch {
            /* best effort cleanup of older installers */
          }
        }
      }
      const safeVer = pkg.version.replace(/[^0-9A-Za-z.-]/g, '_');
      destPath = path.join(updatesDir, `CrunchCode-${safeVer}-setup.exe`);
      const tmpPath = `${destPath}.${process.pid}.tmp`;
      fs.writeFileSync(tmpPath, bytes);
      fs.renameSync(tmpPath, destPath);
    } catch (err) {
      return fail('write', (err && err.message) || err);
    }
    if (st.cancelled || this.installState !== st) return;

    st.verifiedPath = destPath;

    const tickWait = () => {
      if (st.cancelled || this.installState !== st) return;
      const count = Number(runningCount()) || 0;
      if (st.when === 'idle' && count > 0) {
        const list = runningList();
        const changed = st.phase !== 'waiting' || st.runningCount !== count;
        st.phase = 'waiting';
        st.runningCount = count;
        st.running = Array.isArray(list) ? list : [];
        if (changed) this.tell({ type: 'update', update: this.view() });
        this.installTimer = setTimeout(tickWait, 1000);
        if (this.installTimer.unref) this.installTimer.unref();
        return;
      }
      this._launchVerifiedInstaller(st);
    };
    tickWait();
  }

  _launchVerifiedInstaller(st) {
    if (st.cancelled || this.installState !== st || !st.verifiedPath) return;
    st.phase = 'launching';
    st.runningCount = 0;
    st.running = [];
    this.tell({ type: 'update', update: this.view() });

    const payload = {
      crunch: 'supervisor',
      type: 'install_update',
      version: st.version,
      path: st.verifiedPath,
      sha256: st.sha256,
    };
    this.installTimer = setTimeout(() => {
      if (st.cancelled || this.installState !== st) return;
      if (fromRestart) {
        try {
          const runDir = path.join(this.dataDir, 'run');
          fs.mkdirSync(runDir, { recursive: true });
          const target = path.join(runDir, 'install-update.json');
          const tmp = `${target}.${process.pid}.tmp`;
          fs.writeFileSync(tmp, `${JSON.stringify({ ...payload, pid: process.pid, requestedAt: Date.now() })}\n`);
          fs.renameSync(tmp, target);
        } catch (err) {
          this.log(`  ✗ desktop update signal write failed: ${(err && err.message) || err}`);
        }
      }
      if (this.mode === 'desktop') {
        try {
          process.stdout.write(`${JSON.stringify(payload)}\n`);
        } catch {
          /* stdout closed */
        }
      }
    }, 150);
    if (this.installTimer.unref) this.installTimer.unref();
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
