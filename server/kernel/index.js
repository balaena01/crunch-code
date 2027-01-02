// The kernel: the rules for tasks and folders, written and proved in Lean (kernel/). It runs as its own
// small program, one request per line in, one JSON line out (kernel/Kernel/Protocol.lean). The app does
// the work; the kernel only says whether a move is allowed. It never decides who does what.
//
// Where it is: CRUNCH_KERNEL (a path, or "off"), else a version-matched build in kernel/.lake/build/bin/,
// else the prebuilt kernel for this machine from the GitHub release pinned in kernel/release.json,
// downloaded once into the data folder (no Lean needed; Node HTTPS, then the OS curl, then gh with github.com
// named: server/release-fetch.js). CRUNCH_KERNEL_BASE_URL names a mirror folder instead of GitHub. The download
// is used only when its SHA-256 is the pinned one and the release was built from exactly the kernel source in
// this folder (a fingerprint of the Lean files); CI rebuilds it from the source and checks the bytes are the
// same. No kernel → kernelPath() is null: shadow mode runs without it, enforced mode refuses to run.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { safeEnv, killTree } from '../tools.js';
import { canWriteStdin } from '../harness/bin.js';
import { DATA_DIR } from '../settings.js';
import { makeDownloader, releaseUrl, mirrorUrl, notDownloadedWhy } from '../release-fetch.js';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const KDIR = path.join(ROOT, 'kernel');
export const EXE = process.platform === 'win32' ? 'crunch-kernel.exe' : 'crunch-kernel';
export const PLATFORM = `${process.platform}-${process.arch}`;
export const LEGACY_RELEASE_REPO = 'balaena01/crunch-code';

export const LAB_THEOREMS = [
  'lab_contract_immutable',
  'lab_finding_requires_evidence',
  'lab_refuter_distinct_provider',
  'lab_immutable_paths_protected',
  'lab_budget_bounded',
  'lab_scope_target_allowed',
];

export function semverGte(version, minVersion = '0.5.0') {
  const parse = (v) => {
    const m = /^(\d+)\.(\d+)\.(\d+)/.exec(String(v || '').trim());
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
  };
  const a = parse(version);
  const b = parse(minVersion);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return true;
}

export function supportsLabKernel(info) {
  if (!info || typeof info !== 'object') return false;
  if (!semverGte(info.version, '0.5.0')) return false;
  const th = Array.isArray(info.theorems) ? info.theorems : [];
  return LAB_THEOREMS.every((name) => th.includes(name));
}

export function labInitFields({
  maxGen = 0,
  maxBranches = 0,
  maxCost = 0,
  maxRate = 60,
  requireDistinctProvider = false,
  evalDigest = '',
  immutableKeys = [],
  allowedTargets = [],
  deniedTargets = [],
  allowedMethods = [],
} = {}) {
  return [
    'lab_init',
    Number(maxGen) || 0,
    Number(maxBranches) || 0,
    Number(maxCost) || 0,
    Number(maxRate) || 0,
    requireDistinctProvider ? 'true' : 'false',
    String(evalDigest || ''),
    ...(immutableKeys || []).filter(Boolean).map((k) => `imm:${k}`),
    ...(allowedTargets || []).filter(Boolean).map((o) => `allow:${o}`),
    ...(deniedTargets || []).filter(Boolean).map((o) => `deny:${o}`),
    ...(allowedMethods || []).filter(Boolean).map((m) => `meth:${m}`),
  ];
}

export function labBranchOpenFields({ gen, branchId, provider, cost = 0 }) {
  return ['lab_branch_open', Number(gen) || 0, String(branchId || ''), String(provider || ''), Number(cost) || 0];
}

export function labCheckTargetFields({ origin, method, now }) {
  return ['lab_check_target', String(origin || ''), String(method || ''), Math.max(0, Math.floor(Number(now) || 0))];
}

export function labRecordEvidenceFields({ evidenceId, branchId, ok, evalDigest }) {
  return ['lab_record_evidence', String(evidenceId || ''), String(branchId || ''), ok ? 'true' : 'false', String(evalDigest || '')];
}

export function labRecordRefuteFields({ refuteId, evidenceId, originProvider, refuterProvider, passed }) {
  return ['lab_record_refute', String(refuteId || ''), String(evidenceId || ''), String(originProvider || ''), String(refuterProvider || ''), passed ? 'true' : 'false'];
}

export function labPromoteFindingFields({ findingId, evidenceId, refuteId }) {
  return ['lab_promote_finding', String(findingId || ''), String(evidenceId || ''), String(refuteId || '')];
}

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

// the public release needs no sign-in: Node HTTPS, then the OS curl, then gh with github.com named
const downloadAsset = makeDownloader({ userAgent: 'crunch-code-kernel-fetch' });

let fetching = null;
// download(url, { repo, tag, name, gh }) gives the bytes, or null / an Error with the reasons.
// baseUrl (CRUNCH_KERNEL_BASE_URL): a mirror folder with the release's files under their own names; same SHA-256 check.
export function fetchKernel({ log = () => {}, release = readRelease(), download = downloadAsset, baseUrl = process.env.CRUNCH_KERNEL_BASE_URL || '' } = {}) {
  if (fetching) return fetching;
  fetching = (async () => {
    const r = release;
    const have = fetched(r);
    if (have.path || have.why !== 'not downloaded yet') return have;
    const want = r.files[PLATFORM];
    const dest = fetchedPath(r);
    const github = releaseUrl(r.repo, r.tag, want.name);
    const mirror = baseUrl ? mirrorUrl(baseUrl, want.name) : null;
    if (baseUrl && !mirror) return { path: null, why: 'CRUNCH_KERNEL_BASE_URL is not an http(s) URL' };
    let buf = null;
    let reason = '';
    try {
      buf = await download(mirror || github, { repo: r.repo, tag: r.tag, name: want.name, gh: !mirror });
    } catch (err) {
      reason = err && err.message ? err.message : String(err);
    }
    if (!buf) {
      const from = mirror ? 'the mirror in CRUNCH_KERNEL_BASE_URL' : `${r.repo} ${r.tag}`;
      return { path: null, why: notDownloadedWhy({ name: want.name, from, reason, url: github, sha256: want.sha256, envName: 'CRUNCH_KERNEL' }) };
    }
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

let probedStamp = '';
let probedInfo = null;
// Synchronous hello probe (cached by file path + mtime/size/ino) for synchronous pre-flight checks such as LabHost.prepare.
export function probeKernelInfoSync() {
  const file = kernelPath();
  if (!file) return { available: false, version: null, theorems: [], path: null, supportsLab: false };
  const st = statFile(file);
  if (!st) return { available: false, version: null, theorems: [], path: null, supportsLab: false };
  const stamp = `${file}|${st.mtimeMs}:${st.size}:${st.ino}`;
  if (probedInfo && probedStamp === stamp) return probedInfo;
  const result = spawnSync(file, [], { input: 'hello\n', encoding: 'utf8', windowsHide: true, timeout: 4000, env: safeEnv() });
  let info = { available: false, version: null, theorems: [], path: file, supportsLab: false };
  try {
    const hello = JSON.parse(result.stdout?.trim());
    if (result.status === 0 && hello && hello.ok === true && hello.kernel === 'crunch-kernel' && /^[\w.-]{1,50}$/.test(hello.version || '')) {
      const theorems = Array.isArray(hello.theorems) ? hello.theorems : [];
      info = { available: true, version: hello.version, theorems, path: file, supportsLab: supportsLabKernel({ version: hello.version, theorems }) };
    }
  } catch {
    /* unreadable or incompatible binary */
  }
  probedStamp = stamp;
  probedInfo = info;
  return info;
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
    const onPipeBroken = (why) => {
      if (this.dead) return;
      this.die(why);
      if (this.child && this.child.exitCode == null) killTree(this.child);
    };
    child?.stdin?.on('error', (err) => onPipeBroken(`stdin error: ${err?.message || err}`));
    child?.stdin?.on('close', () => onPipeBroken('stdin closed'));
    child?.stdout?.on('error', (err) => onPipeBroken(`stdout error: ${err?.message || err}`));
    child?.stderr?.on('error', () => {});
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
  send(req, timeout = 20000) {
    if (this.dead) return Promise.reject(new Error(`kernel ${this.dead}`));
    if (!this.child || !canWriteStdin(this.child.stdin)) {
      return Promise.reject(new Error('kernel stdin is closed'));
    }
    const line = Array.isArray(req) ? req.map(field).join('\t') : String(req);
    return new Promise((resolve, reject) => {
      const w = { resolve, reject, timer: null };
      w.timer = setTimeout(() => {
        this.die('timed out');
        killTree(this.child);
      }, timeout);
      this.waiting.push(w);
      try {
        this.child.stdin.write(`${line}\n`);
      } catch (err) {
        clearTimeout(w.timer);
        const idx = this.waiting.indexOf(w);
        if (idx >= 0) this.waiting.splice(idx, 1);
        reject(err);
      }
    });
  }

  supportsLab() {
    return supportsLabKernel(this.info);
  }

  labInit(opts, timeout = 4000) {
    return this.send(labInitFields(opts), timeout);
  }

  labBranchOpen(opts, timeout = 4000) {
    return this.send(labBranchOpenFields(opts), timeout);
  }

  labCheckTarget(opts, timeout = 4000) {
    return this.send(labCheckTargetFields(opts), timeout);
  }

  labRecordEvidence(opts, timeout = 4000) {
    return this.send(labRecordEvidenceFields(opts), timeout);
  }

  labRecordRefute(opts, timeout = 4000) {
    return this.send(labRecordRefuteFields(opts), timeout);
  }

  labPromoteFinding(opts, timeout = 4000) {
    return this.send(labPromoteFindingFields(opts), timeout);
  }

  close() {
    this.die('closed');
    try {
      if (this.child.stdin && !this.child.stdin.writableEnded && !this.child.stdin.destroyed) this.child.stdin.end();
    } catch {
      /* gone */
    }
    setTimeout(() => {
      if (this.child.exitCode == null) killTree(this.child);
    }, 1500).unref();
  }
}
