// Lightweight in-process runtime metrics for Crunch Sh.
// Tracks command counts, output compression savings, active background sessions, and errors.
// Contains only aggregate numbers (never paths, commands, or secrets).

const CALL_KINDS = new Set(['run', 'run_batch', 'session']);

export class ShMetrics {
  constructor() {
    this.reset();
  }

  reset() {
    this.calls = { total: 0, run: 0, run_batch: 0, session: 0 };
    this.rawBytes = 0;
    this.returnedBytes = 0;
    this.savedBytes = 0;
    this.errors = 0;
    this.startedAt = Date.now();
  }

  record({ kind, ok = true, rawBytes = 0, returnedBytes = 0 } = {}) {
    if (CALL_KINDS.has(kind)) {
      this.calls.total += 1;
      this.calls[kind] += 1;
    }
    if (!ok) {
      this.errors += 1;
    }
    const raw = Math.max(0, Math.floor(Number(rawBytes) || 0));
    const ret = Math.max(0, Math.floor(Number(returnedBytes) || 0));
    if (raw > 0) {
      const effectiveRet = Math.min(raw, ret);
      this.rawBytes += raw;
      this.returnedBytes += effectiveRet;
      this.savedBytes += raw - effectiveRet;
    }
  }

  snapshot({ activeSessions = 0 } = {}) {
    const savedPct = this.rawBytes > 0 ? Math.round((this.savedBytes / this.rawBytes) * 100) : 0;
    return {
      calls: { ...this.calls },
      rawBytes: this.rawBytes,
      returnedBytes: this.returnedBytes,
      savedBytes: this.savedBytes,
      savedPct,
      activeSessions: Math.max(0, Math.floor(Number(activeSessions) || 0)),
      errors: this.errors,
      startedAt: this.startedAt,
    };
  }
}

export const sharedShMetrics = new ShMetrics();

export function getShMetrics(opts = {}) {
  return sharedShMetrics.snapshot(opts);
}

export function resetShMetrics() {
  sharedShMetrics.reset();
}
