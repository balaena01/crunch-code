// Release resolution, download, SHA-256 verification, and removal for Crunch Mouse binaries.
// Mirrors server/sh/release.js using server/release-fetch.js (HTTPS GitHub Release -> OS curl -> gh).
// Downloaded binaries live in DATA_DIR/extensions/crunch-mouse/<tag>/<platform>/crunch-mouse[.exe].
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DATA_DIR } from './settings.js';
import { makeDownloader, releaseUrl, mirrorUrl, notDownloadedWhy } from './release-fetch.js';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const MOUSE_DIR = path.join(ROOT, 'mouse');
export const MOUSE_RELEASE_FILE = path.join(MOUSE_DIR, 'release.json');
export const DEFAULT_MOUSE_REPO = 'balaena01/crunch-mouse';
export const PLATFORM = `${process.platform}-${process.arch}`;
export const SUPPORTED_MOUSE_OS = new Set(['win32', 'linux', 'darwin']);

export function isSupportedMousePlatform(platform = PLATFORM) {
  const osName = String(platform || '').split('-')[0];
  return SUPPORTED_MOUSE_OS.has(osName);
}

export function mouseExeFor(platform = PLATFORM) {
  return String(platform || '').startsWith('win32-') ? 'crunch-mouse.exe' : 'crunch-mouse';
}

export const MOUSE_EXE = mouseExeFor(PLATFORM);

export const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

export function readMouseRelease(file = MOUSE_RELEASE_FILE) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!raw || typeof raw !== 'object') return null;
    return {
      repo: raw.repo || DEFAULT_MOUSE_REPO,
      tag: raw.tag || null,
      status: raw.status || null,
      files: raw.files && typeof raw.files === 'object' ? raw.files : {},
    };
  } catch {
    return null;
  }
}

export function mouseExtensionDir(dataDir = DATA_DIR) {
  return path.join(dataDir, 'extensions', 'crunch-mouse');
}

export function mouseFetchedPath(release, { dataDir = DATA_DIR, platform = PLATFORM } = {}) {
  const safeTag = String((release && release.tag) || 'latest').replace(/[^\w.-]/g, '_');
  return path.join(mouseExtensionDir(dataDir), safeTag, platform, mouseExeFor(platform));
}

export function isMouseReleaseReady(release = readMouseRelease(), platform = PLATFORM) {
  if (!isSupportedMousePlatform(platform)) return false;
  if (!release || !release.tag || !release.files || !release.files[platform]) return false;
  const entry = release.files[platform];
  return !!(entry && typeof entry.name === 'string' && entry.name.trim() && /^[0-9a-f]{64}$/i.test(String(entry.sha256 || '')));
}

export function verifyMouseFetched({
  release = readMouseRelease(),
  dataDir = DATA_DIR,
  platform = PLATFORM,
} = {}) {
  if (!isSupportedMousePlatform(platform)) {
    return { path: null, code: 'unsupportedPlatform', why: 'Crunch Mouse is supported on Windows, Linux, and macOS only' };
  }
  if (!release || !release.tag || !release.files || !release.files[platform]) {
    return { path: null, code: 'unreleased', why: 'no published Crunch Mouse release for this platform yet' };
  }
  const want = release.files[platform];
  if (!want || !want.name || !/^[0-9a-f]{64}$/i.test(String(want.sha256 || ''))) {
    return { path: null, code: 'unreleased', why: 'pinned Crunch Mouse release does not have a valid SHA-256 yet' };
  }
  const file = mouseFetchedPath(release, { dataDir, platform });
  try {
    const buf = fs.readFileSync(file);
    if (sha256(buf) !== want.sha256.toLowerCase()) {
      return { path: null, code: 'sha256Mismatch', why: 'downloaded binary SHA-256 mismatch' };
    }
    return { path: file, code: 'ok', why: '' };
  } catch {
    return { path: null, code: 'notDownloaded', why: 'not downloaded yet' };
  }
}

const defaultDownload = makeDownloader({ userAgent: 'crunch-code-mouse-fetch' });

export async function fetchMouseBinary({
  release = readMouseRelease(),
  dataDir = DATA_DIR,
  platform = PLATFORM,
  baseUrl = process.env.CRUNCH_MOUSE_BASE_URL || null,
  download = null,
  log = () => {},
} = {}) {
  const checked = verifyMouseFetched({ release, dataDir, platform });
  if (checked.path) return { ...checked, tag: release.tag };
  if (checked.code !== 'notDownloaded') return { ...checked, tag: (release && release.tag) || null };

  const want = release.files[platform];
  const dest = mouseFetchedPath(release, { dataDir, platform });
  const github = releaseUrl(release.repo, release.tag, want.name);
  const mirror = baseUrl ? mirrorUrl(baseUrl, want.name) : null;
  if (baseUrl && !mirror) {
    return { path: null, code: 'downloadFailed', why: 'CRUNCH_MOUSE_BASE_URL is not an http(s) URL', tag: release.tag };
  }

  let buf = null;
  let reason = '';
  try {
    buf = await (download || defaultDownload)(mirror || github, {
      repo: release.repo,
      tag: release.tag,
      name: want.name,
      gh: !mirror,
    });
  } catch (err) {
    reason = err && err.message ? err.message : String(err);
  }
  if (!buf || !Buffer.isBuffer(buf)) {
    const from = mirror ? 'CRUNCH_MOUSE_BASE_URL' : `${release.repo} ${release.tag}`;
    return {
      path: null,
      code: 'downloadFailed',
      why: notDownloadedWhy({ name: want.name, from, reason, url: github, sha256: want.sha256, envName: 'CRUNCH_MOUSE_BIN' }),
      tag: release.tag,
    };
  }
  const actual = sha256(buf);
  if (actual !== want.sha256.toLowerCase()) {
    return {
      path: null,
      code: 'sha256Mismatch',
      why: `${want.name} SHA-256 mismatch (expected ${want.sha256.slice(0, 12)}, got ${actual.slice(0, 12)})`,
      tag: release.tag,
    };
  }

  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = `${dest}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, buf, { mode: 0o755 });
  if (process.platform !== 'win32') {
    try {
      fs.chmodSync(tmp, 0o755);
    } catch {
      /* best effort */
    }
  }
  fs.renameSync(tmp, dest);
  log(`crunch-mouse: downloaded ${release.tag} ${want.name} (${actual.slice(0, 12)})`);
  return { path: dest, code: 'ok', why: '', tag: release.tag };
}

export function hasDownloadedMouse({ dataDir = DATA_DIR, release = readMouseRelease(), platform = PLATFORM } = {}) {
  const extDir = mouseExtensionDir(dataDir);
  if (!fs.existsSync(extDir)) return false;
  if (release && release.tag) {
    const p = mouseFetchedPath(release, { dataDir, platform });
    if (fs.existsSync(p)) return true;
  }
  try {
    return fs.readdirSync(extDir).length > 0;
  } catch {
    return false;
  }
}

export function removeMouseBinary({ dataDir = DATA_DIR } = {}) {
  const dir = mouseExtensionDir(dataDir);
  if (!fs.existsSync(dir)) return { removed: false };
  fs.rmSync(dir, { recursive: true, force: true });
  return { removed: true };
}
