// Release resolution, source fingerprinting, and SHA-256 verification for crunch-sh binaries.
// Mirrors the Lean kernel distribution pattern (server/kernel/index.js), publishing to the same
// repository (balaena01/crunch-code) under `sh-v*` tags (--latest=false, GITHUB_TOKEN, no PAT).
//
// Resolution order:
//   1. CRUNCH_SH=off|0|false|no   -> disabled (null)
//   2. CRUNCH_SH=<explicit path>  -> explicit binary (also supports future Tauri sidecar)
//   3. shell/target/release/crunch-sh(.exe) -> local developer build
//   4. DATA_DIR/sh/<tag>/<platform>/crunch-sh(.exe) -> verified against shell/release.json
//      (both sourceHash() and SHA-256 must match)
//   5. Otherwise -> null (safe fallback to legacy Node shell)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DATA_DIR } from '../settings.js';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const SH_DIR = path.join(ROOT, 'shell');
export const EXE = process.platform === 'win32' ? 'crunch-sh.exe' : 'crunch-sh';
export const PLATFORM = `${process.platform}-${process.arch}`;
export const DEFAULT_RELEASE_REPO = 'balaena01/crunch-code';
export const LOCAL_BIN = path.join(SH_DIR, 'target', 'release', EXE);
export const RELEASE_FILE = path.join(SH_DIR, 'release.json');

export const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

// Deterministic ordered list of Rust workspace sources that define crunch-sh behavior.
export function shSources(shDir = SH_DIR) {
  const out = [];
  for (const rel of ['Cargo.toml', 'Cargo.lock', '.cargo/config.toml']) {
    if (fs.existsSync(path.join(shDir, rel))) out.push(rel);
  }
  const walk = (relDir) => {
    const abs = path.join(shDir, relDir);
    if (!fs.existsSync(abs)) return;
    const entries = fs.readdirSync(abs, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      const rel = `${relDir}/${e.name}`;
      if (e.isDirectory()) {
        if (e.name === 'target') continue;
        walk(rel);
      } else if (e.name === 'Cargo.toml' || e.name.endsWith('.rs')) {
        out.push(rel);
      }
    }
  };
  walk('crates');
  return out;
}

// SHA-256 fingerprint of shell/ Rust sources (CRLF normalized to LF for cross-OS reproducibility).
export function sourceHash(shDir = SH_DIR) {
  const h = crypto.createHash('sha256');
  for (const rel of shSources(shDir)) {
    h.update(`${rel}\n`);
    h.update(fs.readFileSync(path.join(shDir, rel), 'utf8').replace(/\r\n/g, '\n'));
    h.update('\n');
  }
  return h.digest('hex');
}

export function readRelease(file = RELEASE_FILE) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!raw || typeof raw !== 'object') return null;
    return {
      repo: raw.repo || DEFAULT_RELEASE_REPO,
      tag: raw.tag || null,
      source: raw.source || null,
      files: raw.files && typeof raw.files === 'object' ? raw.files : {},
    };
  } catch {
    return null;
  }
}

export function fetchedPath(release, { dataDir = DATA_DIR, platform = PLATFORM } = {}) {
  const exe = platform.startsWith('win32-') ? 'crunch-sh.exe' : 'crunch-sh';
  return path.join(dataDir, 'sh', String(release.tag).replace(/[^\w.-]/g, '_'), platform, exe);
}

// Verify a downloaded crunch-sh binary against release.json (both sourceHash and SHA-256).
export function verifyFetched({
  release = readRelease(),
  dataDir = DATA_DIR,
  platform = PLATFORM,
  expectedSource = null,
} = {}) {
  if (!release || !release.tag || !release.files || !release.files[platform]) {
    return { path: null, why: 'no pinned release for this platform' };
  }
  const wantSource = expectedSource || sourceHash();
  if (!release.source || release.source !== wantSource) {
    return { path: null, why: 'pinned release does not match current shell source hash' };
  }
  const want = release.files[platform];
  if (!want || !/^[0-9a-f]{64}$/i.test(String(want.sha256 || ''))) {
    return { path: null, why: 'pinned release has invalid sha256 entry' };
  }
  const file = fetchedPath(release, { dataDir, platform });
  try {
    const buf = fs.readFileSync(file);
    if (sha256(buf) !== want.sha256.toLowerCase()) {
      return { path: null, why: 'downloaded binary SHA-256 mismatch' };
    }
    return { path: file, why: '' };
  } catch {
    return { path: null, why: 'not downloaded yet' };
  }
}

export function downloadUrl(url, hops = 0) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const lib = u.protocol === 'http:' ? http : https;
    lib
      .get(url, { headers: { 'User-Agent': 'crunch-code-sh-fetch', Accept: 'application/octet-stream' }, timeout: 60000 }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && hops < 5) {
          res.resume();
          resolve(downloadUrl(new URL(res.headers.location, url).toString(), hops + 1));
          return;
        }
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error(`HTTP ${res.statusCode}`));
          return;
        }
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve(Buffer.concat(chunks)));
        res.on('error', reject);
      })
      .on('error', reject)
      .on('timeout', function () {
        this.destroy(new Error('timed out'));
      });
  });
}

async function defaultDownload(url, { repo, tag, name }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-sh-fetch-'));
  try {
    const buf = await new Promise((resolve) => {
      execFile('gh', ['release', 'download', tag, '--repo', repo, '--pattern', name, '--dir', tmp], { windowsHide: true, timeout: 120000 }, (err) => {
        if (err) return resolve(null);
        try {
          resolve(fs.readFileSync(path.join(tmp, name)));
        } catch {
          resolve(null);
        }
      });
    });
    return buf || (await downloadUrl(url).catch(() => null));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// Download and verify the pinned release binary for this platform into DATA_DIR/sh/<tag>/<platform>/.
export async function fetchShBinary({
  release = readRelease(),
  dataDir = DATA_DIR,
  platform = PLATFORM,
  expectedSource = null,
  baseUrl = null,
  download = null,
  log = () => {},
} = {}) {
  const checked = verifyFetched({ release, dataDir, platform, expectedSource });
  if (checked.path || checked.why !== 'not downloaded yet') return checked;

  const want = release.files[platform];
  const dest = fetchedPath(release, { dataDir, platform });
  const url = baseUrl
    ? `${String(baseUrl).replace(/\/+$/, '')}/${encodeURIComponent(want.name)}`
    : `https://github.com/${release.repo}/releases/download/${encodeURIComponent(release.tag)}/${encodeURIComponent(want.name)}`;
  const fetcher = download || (baseUrl ? (u) => downloadUrl(u).catch(() => null) : defaultDownload);
  const buf = await fetcher(url, { repo: release.repo, tag: release.tag, name: want.name });
  if (!buf || !Buffer.isBuffer(buf)) {
    return { path: null, why: `could not download ${want.name} from ${release.repo} ${release.tag}` };
  }
  const actual = sha256(buf);
  if (actual !== want.sha256.toLowerCase()) {
    return { path: null, why: `${want.name} SHA-256 mismatch (expected ${want.sha256.slice(0, 12)}, got ${actual.slice(0, 12)})` };
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = `${dest}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, buf, { mode: 0o755 });
  fs.renameSync(tmp, dest);
  log(`crunch-sh: downloaded ${release.tag} ${want.name} (${actual.slice(0, 12)})`);
  return { path: dest, why: '' };
}

function isFile(p) {
  try {
    return fs.existsSync(p) && fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

// Resolve crunch-sh binary in strict priority order:
//   CRUNCH_SH=off -> disabled
//   CRUNCH_SH=<path> -> explicit path (also Tauri sidecar contract)
//   local build (shell/target/release/crunch-sh[.exe]) -> local
//   verified release in DATA_DIR/sh/<tag>/<platform>/ -> release
//   otherwise -> missing (caller falls back to legacy shell)
export function resolveShBinary({
  env = process.env,
  localBin = LOCAL_BIN,
  release = readRelease(),
  dataDir = DATA_DIR,
  platform = PLATFORM,
  expectedSource = null,
} = {}) {
  const raw = env && typeof env.CRUNCH_SH === 'string' ? env.CRUNCH_SH.trim() : '';
  if (/^(off|0|false|no)$/i.test(raw)) {
    return { path: null, source: 'disabled', tag: null, why: 'disabled by CRUNCH_SH' };
  }
  if (raw) {
    const abs = path.resolve(raw);
    if (isFile(abs)) return { path: abs, source: 'env', tag: null, why: '' };
    return { path: null, source: 'missing', tag: null, why: 'CRUNCH_SH binary not found' };
  }
  if (localBin && isFile(localBin)) {
    return { path: localBin, source: 'local', tag: null, why: '' };
  }
  const rel = verifyFetched({ release, dataDir, platform, expectedSource });
  if (rel.path) {
    return { path: rel.path, source: 'release', tag: release.tag, why: '' };
  }
  return { path: null, source: 'missing', tag: release && release.tag ? release.tag : null, why: rel.why || 'not built or downloaded' };
}

// Safe public status for OPTIONS UI (never leaks local filesystem paths).
export function shBinaryStatus(opts = {}) {
  const r = resolveShBinary(opts);
  return {
    available: !!r.path,
    source: r.source,
    ...(r.tag ? { tag: r.tag } : {}),
  };
}
