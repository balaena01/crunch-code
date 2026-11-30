// The kernel: the rules for tasks and folders, written and proved in Lean (kernel/). It runs as its own
// small program, one request per line in, one JSON line out (kernel/Kernel/Protocol.lean). The app does
// the work; the kernel only says whether a move is allowed. It never decides who does what.
//
// Where it is: CRUNCH_KERNEL (a path, or "off"), else kernel/.lake/build/bin/ (after `npm run kernel`, needs
// Lean), else the prebuilt copy for this machine in kernel/bin/<platform>-<arch>/ (no Lean needed). The
// prebuilt copy is used only when kernel/bin/manifest.json says it was built from exactly the kernel source
// in this folder (a fingerprint of the Lean files) and its own hash matches; CI rebuilds it from the source
// and checks the bytes are the same. No kernel → kernelPath() is null and nothing uses it.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { safeEnv, killTree } from '../tools.js';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const KDIR = path.join(ROOT, 'kernel');
export const EXE = process.platform === 'win32' ? 'crunch-kernel.exe' : 'crunch-kernel';
export const PLATFORM = `${process.platform}-${process.arch}`;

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

export function readManifest() {
  try {
    return JSON.parse(fs.readFileSync(path.join(KDIR, 'bin', 'manifest.json'), 'utf8'));
  } catch {
    return null;
  }
}

// the prebuilt kernel for this machine, if it matches this source
export function bundled() {
  const m = readManifest();
  const rel = `${PLATFORM}/${EXE}`;
  if (!m || !m.files || !m.files[rel]) return { path: null, why: 'none for this machine' };
  const file = path.join(KDIR, 'bin', rel);
  try {
    if (m.source !== sourceHash()) return { path: null, why: 'built from an older kernel source' };
    if (sha256(fs.readFileSync(file)) !== m.files[rel]) return { path: null, why: 'does not match its hash' };
    return { path: file, why: '' };
  } catch {
    return { path: null, why: 'cannot be read' };
  }
}

let found;
export function kernelPath() {
  const env = process.env.CRUNCH_KERNEL;
  if (env === 'off') return null;
  if (found !== undefined && !env) return found;
  const isFile = (f) => {
    try {
      return fs.statSync(f).isFile();
    } catch {
      return false;
    }
  };
  if (env) return isFile(env) ? env : null;
  const local = path.join(KDIR, '.lake', 'build', 'bin', EXE);
  found = isFile(local) ? local : bundled().path;
  return found;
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
