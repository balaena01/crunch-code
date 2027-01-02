// Default 'error' listeners for process and child-process stdio pipes.
// On Windows (libuv Pipe backed net.Socket), child stdout/stderr can emit read errors
// with no listener and crash the process; a no-op listener absorbs unhandled errors
// while letting callers' own 'error' listeners still receive every event.
import { ChildProcess } from 'node:child_process';

const STREAM_GUARDED = Symbol('crunch.streamErrorGuarded');
const PROTO_GUARDED = Symbol('crunch.childStdioGuardInstalled');

export function guardStreamError(stream) {
  if (!stream || typeof stream.on !== 'function' || stream[STREAM_GUARDED]) return stream;
  stream[STREAM_GUARDED] = true;
  stream.on('error', () => {});
  return stream;
}

export function guardChildStreams(child) {
  if (!child || typeof child !== 'object') return child;
  guardStreamError(child.stdin);
  guardStreamError(child.stdout);
  guardStreamError(child.stderr);
  if (Array.isArray(child.stdio)) {
    for (const stream of child.stdio) guardStreamError(stream);
  }
  return child;
}

export function installChildStdioGuard({ proc = process } = {}) {
  if (!ChildProcess.prototype[PROTO_GUARDED]) {
    const origSpawn = ChildProcess.prototype.spawn;
    ChildProcess.prototype[PROTO_GUARDED] = true;
    ChildProcess.prototype.spawn = function guardedSpawn(...args) {
      try {
        return origSpawn.apply(this, args);
      } finally {
        guardChildStreams(this);
      }
    };
  }
  if (proc) {
    guardStreamError(proc.stdin);
    guardStreamError(proc.stdout);
    guardStreamError(proc.stderr);
  }
}
