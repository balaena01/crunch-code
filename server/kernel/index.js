// The kernel: the rules for tasks and folders, written and proved in Lean (kernel/). It runs as its own
// small program, one request per line in, one JSON line out (kernel/Kernel/Protocol.lean). The app does
// the work; the kernel only says whether a move is allowed. It never decides who does what.
//
// Where it is: CRUNCH_KERNEL (a path, or "off"), else a version-matched build in kernel/.lake/build/bin/,
// else the prebuilt kernel for this machine from the GitHub release pinned in kernel/release.json,
// downloaded once into the data folder (no Lean needed). The download is used only when its SHA-256 is the
// pinned one and the release was built from exactly the kernel source in this folder (a fingerprint of the
// Lean files); CI rebuilds it from the source and checks the bytes are the same. No kernel → kernelPath()
// is null: shadow mode runs without it, enforced mode refuses to run.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import https from 'node:https';
import { spawn, spawnSync, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { safeEnv, killTree } from '../tools.js';
import { DATA_DIR } from '../settings.js';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const KDIR = path.join(ROOT, 'kernel');
export const EXE = process.platform === 'win32' ? 'crunch-kernel.exe' : 'crunch-kernel';
export const PLATFORM = `${process.platform}-${process.arch}`;
export const LEGACY_RELEASE_REPO = 'balaena01/crunch-code';

export const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

// the kernel source files, in a fixed order
export function kernelSources() {
  const out = ['lean-toolchain', 'lakefile.lean', 'lake-manifest.json', 'Main.lean', 'Kernel.lean'];
  const walk = (dir) => {
    for (const e of fs.readdirSync(path.join(KDIR, dir), { withFileTypes: true }).sort((x, y) => (x.name < y.name ? -1 : 1))) {
      const rel = `${dir}/${e.name}`;
      if (e.isDirectory()) walk(rel);
      else if (e.name.endsWith('.lean')) out.push(rel);
    }
  };
  walk('Kernel');
  return out;
}

// a fingerprint of the kernel source (line endings ignored, so a Windows checkout gives the same one)
export function sourceHash() {
  const h = crypto.createHash('sha256');
  for (const rel of kernelSources()) {
    h.update(`${rel}\n`);
    h.update(fs.readFileSync(path.join(KDIR, rel), 'utf8').replace(/\r\n/g, '\n'));
    h.update('\n');
  }
  return h.digest('hex');
}

export function readRelease(file = path.join(KDIR, 'release.json')) {
  try {
    const release = JSON.parse(fs.readFileSync(file, 'utf8'));
    return { ...release, repo: release.repo ?? LEGACY_RELEASE_REPO };
  } catch {
    return null;
  }
}

// where the pinned release's kernel for this machine goes once downloaded
function fetchedPath(r) {
  return path.join(DATA_DIR, 'kernel', String(r.tag).replace(/[^\w.-]/g, '_'), PLATFORM, EXE);
}

// the downloaded kernel for this machine, if it is the pinned one and matches this source
export function fetched(r = readRelease()) {
  if (!r || !r.files || !r.files[PLATFORM]) return { path: null, why: 'no prebuilt kernel for this machine' };
  if (r.source !== sourceHash()) return { path: null, why: 'the pinned release is for an older kernel source' };
  const file = fetchedPath(r);
  try {
    if (sha256(fs.readFileSync(file)) !== r.files[PLATFORM].sha256) return { path: null, why: 'the download does not match its hash' };
    return { path: file, why: '' };
  } catch {
    return { path: null, why: 'not downloaded yet' };
  }
}

function getUrl(url, hops = 0) {
  return new Promise((resolve, reject) => {
    https
      .get(url, { headers: { 'User-Agent': 'crunch-code-kernel-fetch', Accept: 'application/octet-stream' }, timeout: 60000 }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && hops < 5) {
          res.resume();
          resolve(getUrl(new URL(res.headers.location, url).toString(), hops + 1));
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

// gh also works with a private repository when the user is signed in. The public mirror needs no login.
async function downloadAsset(url, { repo, tag, name }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kernel-fetch-'));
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
    return buf || await getUrl(url).catch(() => null);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

let fetching = null;
export function fetchKernel({ log = () => {}, release = readRelease(), download = downloadAsset } = {}) {
  if (fetching) return fetching;
  fetching = (async () => {
    const r = release;
    const have = fetched(r);
    if (have.path || have.why !== 'not downloaded yet') return have;
    const want = r.files[PLATFORM];
    const dest = fetchedPath(r);
    const url = `https://github.com/${r.repo}/releases/download/${encodeURIComponent(r.tag)}/${encodeURIComponent(want.name)}`;
    const buf = await download(url, { repo: r.repo, tag: r.tag, name: want.name });
    if (!buf) return { path: null, why: `could not download ${want.name} from ${r.repo} ${r.tag} (a private repository needs \`gh auth login\`)` };
    if (sha256(buf) !== want.sha256) return { path: null, why: `${want.name} does not match the pinned SHA-256; not used` };
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, buf, { mode: 0o755 });
    found = undefined;
    log(`kernel: downloaded ${r.tag} ${want.name} (${want.sha256.slice(0, 12)})`);
    return { path: dest, why: '' };
  })().finally(() => {
    fetching = null;
  });
  return fetching;
}

function statFile(file) {
  try {
    const stat = fs.statSync(file);
    return stat.isFile() ? stat : null;
  } catch {
    return null;
  }
}

export function expectedKernelVersion() {
  try {
    const wire = fs.readFileSync(path.join(KDIR, 'Kernel', 'Protocol.lean'), 'utf8');
    return /^def version : String := "([0-9A-Za-z.-]+)"$/m.exec(wire)?.[1] ?? null;
  } catch {
    return null;
  }
}

export function selectKernel(local, expectedVersion, release) {
  let staleLocal = null;
  if (statFile(local)) {
    const result = spawnSync(local, [], { input: 'hello\n', encoding: 'utf8', windowsHide: true, timeout: 4000, env: safeEnv() });
    let version = null;
    try {
      const hello = JSON.parse(result.stdout?.trim());
      if (result.status === 0 && hello.ok === true && hello.kernel === 'crunch-kernel' && /^[\w.-]{1,50}$/.test(hello.version || '')) version = hello.version;
    } catch {
      // Treat an unreadable local build like an incompatible one.
    }
    if (version && version === expectedVersion) return { path: local, source: 'local', expectedVersion, staleLocal };
    staleLocal = { version };
  }
  const file = fetched(release).path;
  return { path: file, source: file ? 'release' : null, expectedVersion, staleLocal };
}

const localBuild = path.join(KDIR, '.lake', 'build', 'bin', EXE);
let found;
let localStamp;
export function kernelSelection() {
  const env = process.env.CRUNCH_KERNEL;
  if (env) {
    const file = env !== 'off' && statFile(env) ? env : null;
    return { path: file, source: file ? 'env' : null, expectedVersion: expectedKernelVersion(), staleLocal: null, disabled: env === 'off' };
  }
  const stat = statFile(localBuild);
  const stamp = stat ? `${stat.mtimeMs}:${stat.size}:${stat.ino}` : '';
  if (!found || stamp !== localStamp) {
    localStamp = stamp;
    found = selectKernel(localBuild, expectedKernelVersion(), readRelease());
  }
  return found;
}

export function kernelPath() {
  return kernelSelection().path;
}

// a field on the wire: tabs and line breaks would split it
export const field = (s) => String(s == null ? '' : s).replace(/[\t\r\n]/g, ' ').trim();

// a path as the kernel compares them: absolute, forward slashes, no trailing slash, one case on Windows
export function normPath(p) {
  let out = path.resolve(String(p || '.')).replace(/\\/g, '/');
  if (out.length > 1) out = out.replace(/\/+$/, '');
  return process.platform === 'win32' ? out.toLowerCase() : out;
}

export class Kernel {
  constructor(child, info) {
    this.child = child;
    this.info = info;
    this.waiting = [];
    this.dead = null;
    this.buf = '';
  }

  // spawn it and say hello; null when there is no kernel or it does not answer
  static async open({ timeout = 4000 } = {}) {
    const file = kernelPath();
    if (!file) return null;
    let child;
    try {
      child = spawn(file, [], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, env: safeEnv() });
    } catch {
      return null;
    }
    const k = new Kernel(child, null);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d) => k.onData(d));
    child.on('error', (err) => k.die(err.message));
    child.on('exit', (code) => k.die(`exited (${code})`));
    child.stdin.on('error', () => {});
    try {
      const hello = await k.send('hello', timeout);
      if (!hello || !hello.ok || hello.kernel !== 'crunch-kernel') throw new Error('not a crunch kernel');
      k.info = { version: hello.version, theorems: hello.theorems || [], path: file };
      return k;
    } catch {
      k.close();
      return null;
    }
  }

  onData(d) {
    this.buf += d;
    let i;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i).trim();
      this.buf = this.buf.slice(i + 1);
      if (!line) continue;
      const w = this.waiting.shift();
      if (!w) continue;
      clearTimeout(w.timer);
      try {
        w.resolve(JSON.parse(line));
      } catch {
        w.reject(new Error(`bad answer: ${line.slice(0, 80)}`));
      }
    }
  }

  die(why) {
    if (this.dead) return;
    this.dead = why || 'closed';
    for (const w of this.waiting.splice(0)) {
      clearTimeout(w.timer);
      w.reject(new Error(`kernel ${this.dead}`));
    }
  }

  // one request (fields joined by tabs, or a ready line); answers come back in order
  send(req, timeout = 4000) {
    if (this.dead) return Promise.reject(new Error(`kernel ${this.dead}`));
    const line = Array.isArray(req) ? req.map(field).join('\t') : String(req);
    return new Promise((resolve, reject) => {
      const w = { resolve, reject, timer: null };
      w.timer = setTimeout(() => {
        this.die('timed out');
        killTree(this.child);
      }, timeout);
      this.waiting.push(w);
      this.child.stdin.write(`${line}\n`);
    });
  }

  close() {
    this.die('closed');
    try {
      this.child.stdin.end();
    } catch {
      /* gone */
    }
    setTimeout(() => {
      if (this.child.exitCode == null) killTree(this.child);
    }, 1500).unref();
  }
}
