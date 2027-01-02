// Resident NDJSON client for crunch-sh (`crunch-sh serve`).
// Multiplexes concurrent requests over stdin/stdout, forwards AbortSignal to `cancel`,
// auto-restarts on unexpected exit, and unrefs the child when idle so scripts exit cleanly.
import { spawn } from 'node:child_process';
import { safeEnv } from '../tools.js';
import { resolveShBinary } from './release.js';

export function resolveBinary(env = process.env) {
  return resolveShBinary({ env }).path;
}

export function isCrunchShAvailable(env = process.env) {
  return !!resolveBinary(env);
}

export class CrunchShClient {
  constructor({ binary = null, env = () => process.env, helloTimeoutMs = 5000 } = {}) {
    this._explicitBinary = binary;
    this._envOf = typeof env === 'function' ? env : () => env;
    this._helloTimeoutMs = helloTimeoutMs;
    this._proc = null;
    this._starting = null;
    this._hello = null;
    this._buf = '';
    this._nextId = 1;
    this._pending = new Map();
    this._activeSessions = new Set();
    this._closed = false;
    this._onProcessExit = () => this._killSync();
    this._hooked = false;
  }

  binaryPath() {
    if (this._explicitBinary) return this._explicitBinary;
    return resolveBinary(this._envOf());
  }

  isAvailable() {
    return !this._closed && !!this.binaryPath();
  }

  get pid() {
    return this._proc ? this._proc.pid : null;
  }

  get protocolInfo() {
    return this._hello;
  }

  hasFeature(name) {
    return !!(this._hello && Array.isArray(this._hello.features) && this._hello.features.includes(name));
  }

  _updateRef() {
    const p = this._proc;
    if (!p || p.exitCode !== null || p.killed) return;
    const busy = this._pending.size > 0 || this._activeSessions.size > 0 || !!this._starting;
    const fn = busy ? 'ref' : 'unref';
    if (typeof p[fn] === 'function') p[fn]();
    for (const s of [p.stdin, p.stdout, p.stderr]) {
      if (s && typeof s[fn] === 'function') s[fn]();
    }
  }

  _killSync() {
    const p = this._proc;
    this._proc = null;
    this._hello = null;
    if (p) this._rejectAll('crunch-sh process killed');
    if (!p || p.exitCode !== null) return;
    try {
      p.kill('SIGKILL');
    } catch {
      /* already exited */
    }
  }

  _rejectAll(reason) {
    for (const [id, entry] of this._pending) {
      this._pending.delete(id);
      if (entry.timer) clearTimeout(entry.timer);
      if (entry.onAbort && entry.signal) entry.signal.removeEventListener('abort', entry.onAbort);
      entry.reject(new Error(reason));
    }
    this._activeSessions.clear();
    this._updateRef();
  }

  _onStdout(chunk) {
    this._buf += chunk.toString('utf8');
    let nl;
    while ((nl = this._buf.indexOf('\n')) >= 0) {
      const line = this._buf.slice(0, nl).trim();
      this._buf = this._buf.slice(nl + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      const entry = this._pending.get(msg.id);
      if (!entry) continue;
      this._pending.delete(msg.id);
      if (entry.timer) clearTimeout(entry.timer);
      if (entry.onAbort && entry.signal) entry.signal.removeEventListener('abort', entry.onAbort);
      this._updateRef();
      if (msg.ok) entry.resolve('result' in msg ? msg.result : msg);
      else entry.reject(new Error(msg.error || 'crunch-sh error'));
    }
  }

  async ensureReady() {
    if (this._closed) throw new Error('crunch-sh client is closed');
    if (this._proc && this._proc.exitCode === null && this._hello && this._proc.stdin && this._proc.stdin.writable && !this._proc.stdin.writableEnded && !this._proc.stdin.destroyed) {
      return this._hello;
    }
    if (this._starting) return this._starting;
    if (this._proc) this._killSync();
    const bin = this.binaryPath();
    if (!bin) throw new Error('crunch-sh binary is unavailable');

    this._starting = (async () => {
      // Support .mjs/.js mock fixtures cross-platform without invoking a shell.
      const isScript = /\.(m?js)$/i.test(bin);
      const child = spawn(isScript ? process.execPath : bin, isScript ? [bin, 'serve'] : ['serve'], {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        env: safeEnv(),
      });
      this._proc = child;
      const onPipeBroken = (reason) => {
        if (this._proc !== child) return;
        this._proc = null;
        this._hello = null;
        this._rejectAll(reason);
        if (child.exitCode === null) {
          try {
            child.kill();
          } catch {
            /* already exited */
          }
        }
      };
      child.stdin?.on('error', (err) => onPipeBroken(`crunch-sh stdin error: ${err?.message || err}`));
      child.stdin?.on('close', () => {
        if (child.exitCode === null) onPipeBroken('crunch-sh stdin closed');
      });
      child.stdout?.on('error', (err) => onPipeBroken(`crunch-sh stdout error: ${err?.message || err}`));
      child.stderr?.on('error', () => {});
      this._buf = '';
      this._hello = null;
      if (!this._hooked) {
        this._hooked = true;
        process.once('exit', this._onProcessExit);
      }
      let stderrTail = '';
      // A UTF-8 character may straddle two OS pipe reads.
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (d) => {
        if (this._proc !== child) return;
        this._onStdout(d);
      });
      child.stderr.on('data', (d) => {
        if (stderrTail.length < 4000) stderrTail += d.toString('utf8');
      });
      child.on('error', (err) => {
        if (this._proc !== child) return;
        this._proc = null;
        this._hello = null;
        this._rejectAll(`crunch-sh spawn error: ${err.message}`);
      });
      child.on('close', (code, sig) => {
        if (this._proc !== child) return;
        this._proc = null;
        this._hello = null;
        const detail = stderrTail.trim() ? `: ${stderrTail.trim().slice(0, 300)}` : '';
        this._rejectAll(`crunch-sh exited (${sig || code})${detail}`);
      });
      const hello = await this._sendRaw('hello', {}, { timeoutMs: this._helloTimeoutMs });
      if (!hello || hello.engine !== 'crunch-sh') {
        this._killSync();
        throw new Error(`unexpected crunch-sh hello: ${JSON.stringify(hello)}`);
      }
      this._hello = hello;
      this._updateRef();
      return hello;
    })();

    try {
      return await this._starting;
    } finally {
      this._starting = null;
      this._updateRef();
    }
  }

  _sendRaw(method, params = {}, { signal = null, timeoutMs = 0, cancellable = false } = {}) {
    const p = this._proc;
    if (!p || p.exitCode !== null || !p.stdin || !p.stdin.writable || p.stdin.writableEnded || p.stdin.destroyed) {
      return Promise.reject(new Error('crunch-sh process is not running'));
    }
    if (signal && signal.aborted) {
      return Promise.reject(Object.assign(new Error('aborted'), { code: 'ABORT_ERR' }));
    }
    const id = this._nextId++;
    const line = `${JSON.stringify({ id, method, params })}\n`;
    return new Promise((resolve, reject) => {
      const entry = { resolve, reject, timer: null, signal, onAbort: null };
      if (timeoutMs > 0) {
        entry.timer = setTimeout(() => {
          if (!this._pending.delete(id)) return;
          if (entry.onAbort && signal) signal.removeEventListener('abort', entry.onAbort);
          if (cancellable && this._proc === p) this._fireCancel({ request_id: id });
          this._updateRef();
          reject(new Error(`crunch-sh ${method} timed out after ${timeoutMs} ms`));
        }, timeoutMs);
        if (entry.timer.unref) entry.timer.unref();
      }
      if (signal) {
        entry.onAbort = () => {
          if (!this._pending.has(id)) return;
          if (cancellable && this._proc === p) this._fireCancel({ request_id: id });
          // Give crunch-sh a brief window to reply with cancelled result, then reject if still pending.
          const grace = setTimeout(() => {
            if (!this._pending.delete(id)) return;
            if (entry.timer) clearTimeout(entry.timer);
            this._updateRef();
            reject(Object.assign(new Error('aborted'), { code: 'ABORT_ERR' }));
          }, 1500);
          if (grace.unref) grace.unref();
        };
        signal.addEventListener('abort', entry.onAbort, { once: true });
      }
      this._pending.set(id, entry);
      this._updateRef();
      const onWriteErr = (err) => {
        if (!err) return;
        if (!this._pending.delete(id)) return;
        if (entry.timer) clearTimeout(entry.timer);
        if (entry.onAbort && signal) signal.removeEventListener('abort', entry.onAbort);
        this._updateRef();
        reject(err);
      };
      try {
        p.stdin.write(line, onWriteErr);
      } catch (err) {
        onWriteErr(err);
      }
    });
  }

  _fireCancel(params) {
    const p = this._proc;
    if (!p || p.exitCode !== null || !p.stdin || !p.stdin.writable || p.stdin.writableEnded || p.stdin.destroyed) return;
    const id = this._nextId++;
    try {
      p.stdin.write(`${JSON.stringify({ id, method: 'cancel', params })}\n`);
    } catch {
      /* process closing */
    }
  }

  async request(method, params = {}, opts = {}) {
    await this.ensureReady();
    return this._sendRaw(method, params, opts);
  }

  async inspect(cmd, { cwd = null, env = null, signal = null } = {}) {
    return this.request('inspect', { cmd, ...(cwd ? { cwd } : {}), ...(env ? { env_vars: env } : {}) }, { signal, timeoutMs: 10000 });
  }

  async evaluateGuard(payload, { signal = null, timeoutMs = 10000 } = {}) {
    return this.request('evaluate_guard', payload, { signal, timeoutMs });
  }

  async fsDiskFree(dir, { signal = null, timeoutMs = 5000 } = {}) {
    return this.request('fs_disk_free', { path: String(dir) }, { signal, timeoutMs });
  }

  async fsMeasure(dir, { max = null, signal = null, timeoutMs = 60000 } = {}) {
    return this.request('fs_measure', { path: String(dir), ...(max ? { max } : {}) }, { signal, timeoutMs });
  }

  async fsHashFiles(payload, { signal = null, timeoutMs = 60000 } = {}) {
    return this.request('fs_hash_files', payload, { signal, timeoutMs });
  }

  async fsScanTree(payload, { signal = null, timeoutMs = 60000 } = {}) {
    return this.request('fs_scan_tree', payload, { signal, timeoutMs });
  }

  async fsWatchStart(dir, { signal = null, timeoutMs = 10000 } = {}) {
    return this.request('fs_watch_start', { path: String(dir) }, { signal, timeoutMs });
  }

  async fsWatchPoll(watchId, sinceMs = 0, { signal = null, timeoutMs = 5000 } = {}) {
    return this.request('fs_watch_poll', { watch_id: watchId, since_ms: sinceMs }, { signal, timeoutMs });
  }

  async fsWatchStop(watchId, { signal = null, timeoutMs = 5000 } = {}) {
    return this.request('fs_watch_stop', { watch_id: watchId }, { signal, timeoutMs });
  }

  async imgCutoutFile(payload, { signal = null, timeoutMs = 60000 } = {}) {
    return this.request('img_cutout_file', payload, { signal, timeoutMs });
  }

  async imgDecodeFile(payload, { signal = null, timeoutMs = 60000 } = {}) {
    return this.request('img_decode_file', payload, { signal, timeoutMs });
  }

  async imgImportCharacter(payload, { signal = null, timeoutMs = 120000 } = {}) {
    return this.request('img_import_character', payload, { signal, timeoutMs });
  }

  async run(payload, { signal = null } = {}) {
    const timeout = Math.max(1000, Math.min(300000, Number(payload.timeout_ms) || 60000));
    const res = await this.request('run', { ...payload, timeout_ms: timeout }, { signal, timeoutMs: timeout + 15000, cancellable: true });
    if (res && res.detached_session_id) {
      this._activeSessions.add(res.detached_session_id);
      this._updateRef();
    }
    return res;
  }

  async runBatch(payload, { signal = null } = {}) {
    if (payload.batch_timeout_ms != null || payload.compact) {
      await this.ensureReady();
      if (payload.batch_timeout_ms != null && !this.hasFeature('batch_timeout')) {
        throw new Error('This crunch-sh binary does not support a batch deadline. No jobs were started.');
      }
      if (payload.compact && !this.hasFeature('preview')) {
        throw new Error('This crunch-sh binary cannot compact a batch without changing dependency output.');
      }
    }
    const timeout = Math.max(1000, Math.min(300000, Number(payload.timeout_ms) || 60000));
    // Serial jobs and dependency chains can consume every individual budget.
    const jobs = [...(payload.cmds || []), ...(payload.jobs || [])];
    const serial = jobs.reduce((sum, j) => sum + Math.max(1, Number(j?.timeout_ms) || timeout), 0);
    const deadline = Number(payload.batch_timeout_ms) || serial || timeout;
    const timeoutMs = Math.min(2147483647, deadline + 20000);
    return this.request('run_batch', { ...payload, timeout_ms: timeout }, { signal, timeoutMs, cancellable: true });
  }

  async session(payload, { signal = null } = {}) {
    if (payload.direct) {
      await this.ensureReady();
      if (!this.hasFeature('session_direct')) throw new Error('This crunch-sh binary does not support direct sessions.');
    }
    if (payload.peek || payload.cursor != null || payload.max_bytes != null) {
      await this.ensureReady();
      if (!this.hasFeature('session_cursor')) {
        throw new Error('This crunch-sh binary cannot peek at logs. No output was consumed.');
      }
    }
    const defaultTimeout = payload.wait_for ? 30000 : 15000;
    const requested = Number(payload.timeout_ms) || Number(payload.wait_ms) || defaultTimeout;
    const timeout = Math.max(1000, Math.min(120000, requested));
    const params = { ...payload };
    if (params.session_id && !params.id) {
      params.id = params.session_id;
      delete params.session_id;
    }
    const res = await this.request('session', params, { signal, timeoutMs: timeout + 15000, cancellable: true });
    const sid = (res && res.id) || params.id || null;
    if (params.action === 'start' && sid && !res.exited) this._activeSessions.add(sid);
    if (params.action === 'kill' && sid) this._activeSessions.delete(sid);
    if (sid && res && res.exited) this._activeSessions.delete(sid);
    this._updateRef();
    return res;
  }

  async cancel(payload = {}) {
    if (!this._proc || this._proc.exitCode !== null) return { cancelled: 0 };
    try {
      return await this._sendRaw('cancel', payload, { timeoutMs: 5000 });
    } catch {
      return { cancelled: 0 };
    }
  }

  async cacheStats() {
    return this.request('cache_stats', {}, { timeoutMs: 5000 });
  }

  close() {
    this._closed = true;
    this._rejectAll('crunch-sh client closed');
    const p = this._proc;
    this._proc = null;
    this._hello = null;
    if (this._hooked) {
      this._hooked = false;
      process.removeListener('exit', this._onProcessExit);
    }
    if (!p || p.exitCode !== null) return;
    try {
      if (p.stdin && !p.stdin.writableEnded && !p.stdin.destroyed) p.stdin.end();
    } catch {
      /* ignore */
    }
    const killer = setTimeout(() => {
      try {
        if (p.exitCode === null) p.kill('SIGKILL');
      } catch {
        /* already gone */
      }
    }, 500);
    if (killer.unref) killer.unref();
  }
}

let sharedClient = null;
export function getSharedShClient() {
  if (!sharedClient || sharedClient._closed) sharedClient = new CrunchShClient();
  return sharedClient;
}

export function closeSharedShClient() {
  if (!sharedClient) return;
  sharedClient.close();
  sharedClient = null;
}
