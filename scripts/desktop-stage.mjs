#!/usr/bin/env node
// Stages the Crunch Code desktop bundle payload into `desktop/staged/` (gitignored)
// for Tauri v2 NSIS packaging or local end-to-end verification:
//   - package.json, server/, web/, art/characters/prompts/ (runtime files only)
//   - binaries/node.exe (official Node 22 LTS with SHA-256 verification, or --node/--node-system)
//   - binaries/crunch-sh.exe (built release binary or pinned release cache)
//   - binaries/crunch-kernel.exe (optional, from kernel/.lake/build/bin or release cache)
//
// Usage:
//   node scripts/desktop-stage.mjs                        # stage into desktop/staged (downloads pinned Node if needed)
//   node scripts/desktop-stage.mjs --node-system          # copy current process.execPath as node.exe (fast local test)
//   node scripts/desktop-stage.mjs --node <path>          # copy explicit node.exe
//   node scripts/desktop-stage.mjs --out <dir>            # stage into a custom directory (e.g. inside CRUNCH_SCRATCH)
//   node scripts/desktop-stage.mjs --clean                # clean desktop/staged/ back to .gitkeep
//   node scripts/desktop-stage.mjs --check-version        # assert package.json / Cargo.toml / tauri.conf.json versions match
import crypto from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveShBinary } from '../server/sh/release.js';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_OUT = path.join(ROOT, 'desktop', 'staged');

// Pinned official Node.js 22 LTS (OpenJS Authenticode-signed win-x64/node.exe).
export const PINNED_NODE = {
  version: 'v22.23.5',
  win32_x64_url: 'https://nodejs.org/dist/v22.23.5/win-x64/node.exe',
  win32_x64_sha256: '247e9693d316da9857e44990e5e11709f596f18112251b8026ec6eed80bdf38a',
};

const EXCLUDED_NAMES = new Set(['.DS_Store', 'Thumbs.db', 'node_modules', '.git']);
const EXCLUDED_SUFFIXES = ['.bak', '.tmp', '.test.js', '.test.mjs'];

export function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.allocUnsafe(256 * 1024);
    let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(n === buf.length ? buf : buf.subarray(0, n));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

function shouldSkipName(name) {
  if (EXCLUDED_NAMES.has(name)) return true;
  const low = name.toLowerCase();
  return EXCLUDED_SUFFIXES.some((s) => low.endsWith(s));
}

function copyTree(srcDir, dstDir, stats) {
  if (!fs.existsSync(srcDir)) return;
  fs.mkdirSync(dstDir, { recursive: true });
  for (const ent of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (shouldSkipName(ent.name)) continue;
    const src = path.join(srcDir, ent.name);
    const dst = path.join(dstDir, ent.name);
    if (ent.isDirectory()) {
      copyTree(src, dst, stats);
    } else if (ent.isFile()) {
      fs.copyFileSync(src, dst);
      stats.files++;
      stats.bytes += fs.statSync(dst).size;
    }
  }
}

function downloadToFile(url, dest, maxRedirects = 5) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'User-Agent': 'crunch-code-desktop-stage' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && maxRedirects > 0) {
        res.resume();
        const nextUrl = new URL(res.headers.location, url).toString();
        downloadToFile(nextUrl, dest, maxRedirects - 1).then(resolve, reject);
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`HTTP ${res.statusCode} downloading ${url}`));
        return;
      }
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const tmp = `${dest}.${process.pid}.tmp`;
      const out = fs.createWriteStream(tmp);
      res.pipe(out);
      out.on('finish', () => {
        out.close(() => {
          try {
            fs.renameSync(tmp, dest);
            resolve(dest);
          } catch (err) {
            reject(err);
          }
        });
      });
      out.on('error', (err) => {
        try {
          fs.rmSync(tmp, { force: true });
        } catch {
          /* ignore */
        }
        reject(err);
      });
    });
    req.on('error', reject);
  });
}

function fetchText(url, maxRedirects = 5) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'User-Agent': 'crunch-code-desktop-stage' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && maxRedirects > 0) {
        res.resume();
        fetchText(new URL(res.headers.location, url).toString(), maxRedirects - 1).then(resolve, reject);
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`HTTP ${res.statusCode} fetching ${url}`));
        return;
      }
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve(data));
    });
    req.on('error', reject);
  });
}

export function checkVersionSync() {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const tauri = JSON.parse(fs.readFileSync(path.join(ROOT, 'desktop', 'tauri.conf.json'), 'utf8'));
  const cargoToml = fs.readFileSync(path.join(ROOT, 'desktop', 'Cargo.toml'), 'utf8');
  const cargoMatch = /^version\s*=\s*"([^"]+)"/m.exec(cargoToml);
  const cargoVer = cargoMatch ? cargoMatch[1] : null;
  const ok = pkg.version === tauri.version && pkg.version === cargoVer;
  return { ok, packageJson: pkg.version, tauriConf: tauri.version, cargoToml: cargoVer };
}

async function resolveNodeBinary({ nodePath = null, nodeSystem = false, nodeVersion = PINNED_NODE.version, nodeSha256 = null, cacheDir = null, log = console.log } = {}) {
  if (nodePath) {
    const p = path.resolve(nodePath);
    if (!fs.existsSync(p)) throw new Error(`specified --node path does not exist: ${p}`);
    return { path: p, source: 'explicit', version: 'custom', sha256: sha256File(p) };
  }
  if (nodeSystem) {
    return { path: process.execPath, source: 'system', version: process.version, sha256: sha256File(process.execPath) };
  }
  if (process.platform !== 'win32') {
    throw new Error('automatic official node.exe download is only supported on Windows (use --node or --node-system elsewhere)');
  }

  const ver = nodeVersion.startsWith('v') ? nodeVersion : `v${nodeVersion}`;
  let expectedSha = nodeSha256 || (ver === PINNED_NODE.version ? PINNED_NODE.win32_x64_sha256 : null);
  const url = `https://nodejs.org/dist/${ver}/win-x64/node.exe`;
  if (!expectedSha) {
    log(`  fetching SHASUMS256.txt for Node ${ver}...`);
    const sums = await fetchText(`https://nodejs.org/dist/${ver}/SHASUMS256.txt`);
    const line = sums.split('\n').find((l) => /\bwin-x64\/node\.exe\s*$/.test(l.trim()));
    if (!line) throw new Error(`could not find win-x64/node.exe in SHASUMS256.txt for ${ver}`);
    expectedSha = line.trim().split(/\s+/)[0].toLowerCase();
  }

  const baseCache = cacheDir
    || (process.env.CRUNCH_SCRATCH && fs.existsSync(process.env.CRUNCH_SCRATCH) ? path.join(process.env.CRUNCH_SCRATCH, 'node-cache') : path.join(os.tmpdir(), 'crunch-node-cache'));
  const cached = path.join(baseCache, `node-${ver}-win-x64.exe`);
  if (fs.existsSync(cached)) {
    const h = sha256File(cached);
    if (h === expectedSha.toLowerCase()) {
      log(`  using cached Node ${ver} (${h.slice(0, 12)})`);
      return { path: cached, source: 'cache', version: ver, sha256: h };
    }
    fs.rmSync(cached, { force: true });
  }

  log(`  downloading official Node ${ver} from ${url}...`);
  await downloadToFile(url, cached);
  const actualSha = sha256File(cached);
  if (actualSha !== expectedSha.toLowerCase()) {
    fs.rmSync(cached, { force: true });
    throw new Error(`SHA-256 mismatch for Node ${ver}: expected ${expectedSha}, got ${actualSha}`);
  }
  log(`  verified Node ${ver} SHA-256 (${actualSha.slice(0, 12)})`);
  return { path: cached, source: 'download', version: ver, sha256: actualSha };
}

function findCrunchSh(explicit = null) {
  const exe = process.platform === 'win32' ? 'crunch-sh.exe' : 'crunch-sh';
  if (explicit) {
    const p = path.resolve(explicit);
    if (!fs.existsSync(p)) throw new Error(`specified --sh path does not exist: ${p}`);
    return p;
  }
  const candidates = [
    path.join(ROOT, 'shell', 'target', 'release', exe),
    path.join(ROOT, 'shell', 'target', 'debug', exe),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  const resolved = resolveShBinary();
  if (resolved && resolved.path && fs.existsSync(resolved.path)) return resolved.path;
  return null;
}

function findKernel(explicit = null) {
  const exe = process.platform === 'win32' ? 'crunch-kernel.exe' : 'crunch-kernel';
  if (explicit) {
    const p = path.resolve(explicit);
    if (!fs.existsSync(p)) throw new Error(`specified --kernel path does not exist: ${p}`);
    return p;
  }
  const built = path.join(ROOT, 'kernel', '.lake', 'build', 'bin', exe);
  if (fs.existsSync(built)) return built;
  return null;
}

export function cleanStaged(outDir = DEFAULT_OUT) {
  const abs = path.resolve(outDir);
  if (fs.existsSync(abs)) {
    for (const ent of fs.readdirSync(abs)) {
      if (ent === '.gitkeep') continue;
      fs.rmSync(path.join(abs, ent), { recursive: true, force: true });
    }
  } else {
    fs.mkdirSync(abs, { recursive: true });
  }
  if (abs === path.resolve(DEFAULT_OUT)) {
    fs.writeFileSync(path.join(abs, '.gitkeep'), '');
  }
}

export async function stageDesktop({
  outDir = DEFAULT_OUT,
  nodePath = null,
  nodeSystem = false,
  nodeVersion = PINNED_NODE.version,
  nodeSha256 = null,
  cacheDir = null,
  shPath = null,
  kernelPath = null,
  requireSh = true,
  log = console.log,
} = {}) {
  const ver = checkVersionSync();
  if (!ver.ok) {
    throw new Error(`version mismatch: package.json=${ver.packageJson}, tauri.conf.json=${ver.tauriConf}, desktop/Cargo.toml=${ver.cargoToml}`);
  }

  const absOut = path.resolve(outDir);
  cleanStaged(absOut);
  const binDir = path.join(absOut, 'binaries');
  fs.mkdirSync(binDir, { recursive: true });

  const stats = { files: 0, bytes: 0 };

  // 1. Copy runtime package.json, server/, web/, and character prompts only (exclude docs/, scripts/, raw art).
  fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(absOut, 'package.json'));
  stats.files++;
  stats.bytes += fs.statSync(path.join(absOut, 'package.json')).size;

  copyTree(path.join(ROOT, 'server'), path.join(absOut, 'server'), stats);
  copyTree(path.join(ROOT, 'web'), path.join(absOut, 'web'), stats);
  copyTree(path.join(ROOT, 'art', 'characters', 'prompts'), path.join(absOut, 'art', 'characters', 'prompts'), stats);

  // 2. Stage bundled Node binary.
  const nodeInfo = await resolveNodeBinary({ nodePath, nodeSystem, nodeVersion, nodeSha256, cacheDir, log });
  const nodeName = process.platform === 'win32' ? 'node.exe' : 'node';
  const nodeDest = path.join(binDir, nodeName);
  fs.copyFileSync(nodeInfo.path, nodeDest);
  const nodeBytes = fs.statSync(nodeDest).size;
  stats.files++;
  stats.bytes += nodeBytes;

  // 3. Stage crunch-sh binary.
  const shSrc = findCrunchSh(shPath);
  if (!shSrc && requireSh) {
    throw new Error('crunch-sh binary not found (build with `cargo build --manifest-path shell/Cargo.toml --release --locked` or pass --sh)');
  }
  let shInfo = null;
  if (shSrc) {
    const shName = process.platform === 'win32' ? 'crunch-sh.exe' : 'crunch-sh';
    const shDest = path.join(binDir, shName);
    fs.copyFileSync(shSrc, shDest);
    const shBytes = fs.statSync(shDest).size;
    stats.files++;
    stats.bytes += shBytes;
    shInfo = { file: `binaries/${shName}`, bytes: shBytes, sha256: sha256File(shDest) };
  }

  // 4. Stage optional Lean kernel binary if available.
  const kernelSrc = findKernel(kernelPath);
  let kernelInfo = null;
  if (kernelSrc) {
    const kName = process.platform === 'win32' ? 'crunch-kernel.exe' : 'crunch-kernel';
    const kDest = path.join(binDir, kName);
    fs.copyFileSync(kernelSrc, kDest);
    const kBytes = fs.statSync(kDest).size;
    stats.files++;
    stats.bytes += kBytes;
    kernelInfo = { file: `binaries/${kName}`, bytes: kBytes, sha256: sha256File(kDest) };
  }

  const manifest = {
    version: ver.packageJson,
    platform: `${process.platform}-${process.arch}`,
    stagedAt: new Date().toISOString(),
    files: stats.files,
    totalBytes: stats.bytes,
    binaries: {
      node: { file: `binaries/${nodeName}`, version: nodeInfo.version, source: nodeInfo.source, bytes: nodeBytes, sha256: nodeInfo.sha256 },
      crunchSh: shInfo,
      kernel: kernelInfo,
    },
  };
  fs.writeFileSync(path.join(absOut, 'staged-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  log(`staged ${stats.files} files (${(stats.bytes / 1024 / 1024).toFixed(2)} MB) into ${absOut}`);
  return manifest;
}

function parseCli(argv) {
  const opts = { clean: false, checkVersion: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--clean') opts.clean = true;
    else if (a === '--check-version') opts.checkVersion = true;
    else if (a === '--node-system') opts.nodeSystem = true;
    else if (a === '--allow-missing-sh') opts.requireSh = false;
    else if (a === '--out') opts.outDir = argv[++i];
    else if (a === '--node') opts.nodePath = argv[++i];
    else if (a === '--node-version') opts.nodeVersion = argv[++i];
    else if (a === '--node-sha256') opts.nodeSha256 = argv[++i];
    else if (a === '--node-cache') opts.cacheDir = argv[++i];
    else if (a === '--sh') opts.shPath = argv[++i];
    else if (a === '--kernel') opts.kernelPath = argv[++i];
    else throw new Error(`unknown argument: ${a}`);
  }
  return opts;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const opts = parseCli(process.argv.slice(2));
  if (opts.checkVersion) {
    const v = checkVersionSync();
    console.log(JSON.stringify(v));
    process.exit(v.ok ? 0 : 1);
  }
  if (opts.clean) {
    cleanStaged(opts.outDir || DEFAULT_OUT);
    console.log(`cleaned ${path.resolve(opts.outDir || DEFAULT_OUT)}`);
    process.exit(0);
  }
  await stageDesktop(opts);
}
