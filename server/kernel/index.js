// The kernel: the rules for tasks and folders, written and proved in Lean (kernel/). It runs as its own
// small program, one request per line in, one JSON line out (kernel/Kernel/Protocol.lean). The app does
// the work; the kernel only says whether a move is allowed. It never decides who does what.
//
// Where it is: CRUNCH_KERNEL (a path, or "off"), else kernel/.lake/build/bin/ (after `npm run kernel`),
// else kernel/bin/ (a prebuilt copy). No kernel → kernelPath() is null and nothing uses it.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { safeEnv, killTree } from '../tools.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const EXE = process.platform === 'win32' ? 'crunch-kernel.exe' : 'crunch-kernel';

export function kernelPath() {
  const env = process.env.CRUNCH_KERNEL;
  if (env === 'off') return null;
  const candidates = [env, path.join(ROOT, 'kernel', '.lake', 'build', 'bin', EXE), path.join(ROOT, 'kernel', 'bin', EXE)];
  for (const f of candidates) {
    if (!f) continue;
    try {
      if (fs.statSync(f).isFile()) return f;
    } catch {
      /* not there */
    }
  }
  return null;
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
