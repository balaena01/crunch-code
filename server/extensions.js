// Unified optional extensions manager for Crunch Code:
//   - crunch-sh    (fast Rust shell, all OS, recommended; backed by shell/release.json + server/sh/release.js)
//   - crunch-mouse (desktop GUI & mouse MCP engine, Windows / Linux / macOS; backed by mouse/release.json + server/mouse-release.js)
//
// crunch-kernel is a required core component and is intentionally NOT managed here.
// All download/resolve hooks are dependency-injectable so tests never touch GitHub or real networks.
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './settings.js';
import {
  LOCAL_BIN as DEFAULT_SH_LOCAL_BIN,
  readRelease as readShRelease,
  resolveShBinary,
  fetchShBinary,
} from './sh/release.js';
import { getShMetrics } from './sh/metrics.js';
import {
  readMouseRelease,
  isSupportedMousePlatform,
  isMouseReleaseReady,
  fetchMouseBinary,
  hasDownloadedMouse,
  removeMouseBinary,
} from './mouse-release.js';
import { discoverCrunchMouse } from './computer-use.js';

export const EXTENSION_IDS = ['crunch-sh', 'crunch-mouse'];

function hasDownloadedSh(dataDir) {
  const dir = path.join(dataDir, 'sh');
  if (!fs.existsSync(dir)) return false;
  try {
    return fs.readdirSync(dir).length > 0;
  } catch {
    return false;
  }
}

function removeShBinary(dataDir) {
  const dir = path.join(dataDir, 'sh');
  if (!fs.existsSync(dir)) return { removed: false };
  fs.rmSync(dir, { recursive: true, force: true });
  return { removed: true };
}

function isShReleaseReady(release, platformKey) {
  if (!release || !release.tag || !release.files || !release.files[platformKey]) return false;
  const want = release.files[platformKey];
  return !!(want && want.name && /^[0-9a-f]{64}$/i.test(String(want.sha256 || '')));
}

function classifyShError(why) {
  const s = String(why || '');
  if (/SHA-256 mismatch/i.test(s)) return 'sha256Mismatch';
  if (/source hash/i.test(s)) return 'sourceMismatch';
  if (/no pinned release|invalid sha256/i.test(s)) return 'unreleased';
  return 'downloadFailed';
}

export class ExtensionsManager {
  constructor({
    settings = null,
    shHost = null,
    computerUse = null,
    dataDir = DATA_DIR,
    platform = process.platform,
    arch = process.arch,
    env = () => process.env,
    shRelease = null,
    mouseRelease = null,
    localShBin = DEFAULT_SH_LOCAL_BIN,
    expectedShSource = null,
    fetchSh = fetchShBinary,
    fetchMouse = fetchMouseBinary,
    resolveSh = resolveShBinary,
    discoverMouse = discoverCrunchMouse,
    download = null,
  } = {}) {
    this.settings = settings;
    this.shHost = shHost;
    this.computerUse = computerUse;
    this.dataDir = dataDir;
    this.platform = platform;
    this.arch = arch;
    this._envOf = typeof env === 'function' ? env : () => env;
    this._shRelease = shRelease;
    this._mouseRelease = mouseRelease;
    this._localShBin = localShBin;
    this._expectedShSource = expectedShSource;
    this._fetchSh = fetchSh;
    this._fetchMouse = fetchMouse;
    this._resolveSh = resolveSh;
    this._discoverMouse = discoverMouse;
    this._download = download;
    this._inFlight = new Set();
  }

  get platformKey() {
    return `${this.platform}-${this.arch}`;
  }

  get isWindows() {
    return this.platform === 'win32';
  }

  get isMouseSupported() {
    return isSupportedMousePlatform(this.platformKey);
  }

  _getShRelease() {
    return this._shRelease !== null ? this._shRelease : readShRelease();
  }

  _getMouseRelease() {
    return this._mouseRelease !== null ? this._mouseRelease : readMouseRelease();
  }

  _shEntry() {
    const rel = this._getShRelease();
    const sel = this._resolveSh({
      env: this._envOf(),
      localBin: this._localShBin,
      release: rel,
      dataDir: this.dataDir,
      platform: this.platformKey,
      expectedSource: this._expectedShSource,
    });
    const downloaded = hasDownloadedSh(this.dataDir);
    const sourceMismatch = sel.source === 'missing' && classifyShError(sel.why) === 'sourceMismatch';
    const releaseReady = !sourceMismatch && isShReleaseReady(rel, this.platformKey);
    const locks = (this.settings && this.settings.env && this.settings.env.locks) || {};
    const metrics = this.shHost && typeof this.shHost.getMetrics === 'function' ? this.shHost.getMetrics() : getShMetrics();
    return {
      id: 'crunch-sh',
      name: 'Crunch Sh',
      sourceMismatch,
      recommended: true,
      supported: true,
      installed: !!sel.path,
      source: sel.source,
      downloaded,
      releaseReady,
      canUninstall: downloaded,
      tag: sel.tag || (rel && rel.tag) || null,
      enabled: this.settings ? !!this.settings.crunchSh : true,
      locked: locks.crunchSh || null,
      installing: this._inFlight.has('crunch-sh'),
      metrics,
    };
  }

  async _mouseEntry({ live = false } = {}) {
    const rel = this._getMouseRelease();
    const supported = this.isMouseSupported;
    const downloaded = hasDownloadedMouse({ dataDir: this.dataDir, release: rel, platform: this.platformKey });
    const releaseReady = isMouseReleaseReady(rel, this.platformKey);
    const locks = (this.settings && this.settings.env && this.settings.env.locks) || {};

    let disc = { available: false, source: 'none', tag: null };
    if (supported) {
      disc = this._discoverMouse({
        env: this._envOf(),
        dataDir: this.dataDir,
        release: rel,
        platform: this.platformKey,
      });
    }

    let cuStatus = null;
    if (supported && disc.available && this.computerUse) {
      try {
        const st = await this.computerUse.getStatus({ ensureRunning: live });
        cuStatus = {
          running: !!st.running,
          kernel_mode: st.kernel_mode || null,
          expected_kernel_mode: st.expected_kernel_mode || null,
          emergency_stopped: !!st.emergency_stopped,
          cursors_count: Array.isArray(st.cursors) ? st.cursors.length : 0,
          assigned_windows: Array.isArray(st.assigned_windows) ? st.assigned_windows : [],
        };
      } catch {
        cuStatus = null;
      }
    }

    return {
      id: 'crunch-mouse',
      name: 'Crunch Mouse',
      recommended: false,
      supported,
      installed: supported && !!disc.available,
      source: supported ? (disc.available ? disc.source : disc.source === 'disabled' ? 'disabled' : 'missing') : 'unsupported',
      downloaded,
      releaseReady,
      canUninstall: downloaded,
      tag: disc.tag || (rel && rel.tag) || null,
      enabled: this.settings ? !!this.settings.computerUseMcp : false,
      locked: locks.computerUseMcp || null,
      installing: this._inFlight.has('crunch-mouse'),
      computerUse: cuStatus,
    };
  }

  async list({ liveMouse = false } = {}) {
    return {
      platform: this.platformKey,
      isWindows: this.isWindows,
      extensions: [this._shEntry(), await this._mouseEntry({ live: liveMouse })],
    };
  }

  async install(id, { download = null } = {}) {
    if (!EXTENSION_IDS.includes(id)) {
      return { ok: false, status: 404, errorCode: 'unknown' };
    }
    if (this._inFlight.has(id)) {
      return { ok: false, status: 409, errorCode: 'busy' };
    }
    this._inFlight.add(id);
    try {
      const dl = download || this._download || null;
      if (id === 'crunch-sh') {
        const rel = this._getShRelease();
        const r = await this._fetchSh({
          release: rel,
          dataDir: this.dataDir,
          platform: this.platformKey,
          expectedSource: this._expectedShSource,
          download: dl,
        });
        if (!r || !r.path) {
          const code = classifyShError(r && r.why);
          return {
            ok: false,
            status: code === 'unreleased' || code === 'sourceMismatch' ? 409 : 502,
            errorCode: code,
            detail: (r && r.why) || '',
          };
        }
        return { ok: true, status: 200, extension: this._shEntry() };
      }

      // crunch-mouse
      if (!this.isMouseSupported) {
        return { ok: false, status: 400, errorCode: 'unsupportedPlatform' };
      }
      const rel = this._getMouseRelease();
      const r = await this._fetchMouse({
        release: rel,
        dataDir: this.dataDir,
        platform: this.platformKey,
        download: dl,
      });
      if (!r || !r.path) {
        const code = (r && r.code) || 'downloadFailed';
        return {
          ok: false,
          status: code === 'unsupportedPlatform' ? 400 : code === 'unreleased' ? 409 : 502,
          errorCode: code,
          detail: (r && r.why) || '',
        };
      }
      return { ok: true, status: 200, extension: await this._mouseEntry({ live: false }) };
    } finally {
      this._inFlight.delete(id);
    }
  }

  async uninstall(id) {
    if (!EXTENSION_IDS.includes(id)) {
      return { ok: false, status: 404, errorCode: 'unknown' };
    }
    if (this._inFlight.has(id)) {
      return { ok: false, status: 409, errorCode: 'busy' };
    }
    if (id === 'crunch-sh') {
      if (this.shHost && this.shHost.client && typeof this.shHost.client.close === 'function') {
        try {
          this.shHost.client.close();
        } catch {
          /* best effort */
        }
      }
      const { removed } = removeShBinary(this.dataDir);
      return { ok: true, status: 200, removed, extension: this._shEntry() };
    }

    if (this.computerUse && typeof this.computerUse.close === 'function') {
      try {
        await this.computerUse.close();
        // Reset closed flag if the user later reinstalls during the same server lifetime.
        this.computerUse._closed = false;
      } catch {
        /* best effort */
      }
    }
    const { removed } = removeMouseBinary({ dataDir: this.dataDir });
    return { ok: true, status: 200, removed, extension: await this._mouseEntry({ live: false }) };
  }
}
