// Persistent disk storage for pipeline workflow runs (DATA_DIR/workflow-runs/<runId>.json).
// Uses atomic temp-file + rename writes (Windows-safe) so a crash never leaves a half-written run file.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR } from '../settings.js';
import { cleanText } from '../diagnostics.js';

export function cleanWorkflowText(text, secrets) {
  return cleanText(text, { secrets, home: '', user: '' });
}

// Scrub result trees, including batch jobs, gate findings and CI runs. Keep
// workflow definitions and the identifiers used to resume a run intact.
export function cleanResult(value, secrets) {
  if (typeof value === 'string') return cleanWorkflowText(value, secrets);
  if (Array.isArray(value)) return value.map((v) => cleanResult(v, secrets));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [
    k, /^(?:id|status|kind|type|verdict|errorCode|.*Id)$/.test(k) ? v : cleanResult(v, secrets),
  ]));
}

export const RUN_ID_RE = /^wr-[a-z0-9]{4,24}(?:-[a-z0-9]{2,12})?$/;
export const TERMINAL_STATUSES = new Set(['completed', 'failed', 'cancelled']);
export const DEFAULT_MAX_TERMINAL_RUNS = 100;

export function newRunId() {
  return `wr-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
}

function writeAtomicJson(filePath, value) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const data = `${JSON.stringify(value, null, 2)}\n`;
  const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmp, data, { mode: 0o600, flag: 'wx' });
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      /* ignore cleanup error */
    }
    throw err;
  }
  try {
    fs.renameSync(tmp, filePath);
  } catch (err) {
    // Windows fallback when destination is briefly locked or EPERM/EEXIST/EBUSY/EACCES
    const code = err && err.code;
    if (code === 'EPERM' || code === 'EEXIST' || code === 'EBUSY' || code === 'EACCES') {
      try {
        fs.writeFileSync(filePath, data, { mode: 0o600 });
        return;
      } finally {
        try {
          fs.rmSync(tmp, { force: true });
        } catch {
          /* ignore cleanup error */
        }
      }
    }
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      /* ignore cleanup error */
    }
    throw err;
  }
}

export class WorkflowRunStore {
  constructor({ dir = path.join(DATA_DIR, 'workflow-runs'), maxTerminal = DEFAULT_MAX_TERMINAL_RUNS, secrets = () => [] } = {}) {
    this.secrets = secrets;
    this.dir = dir;
    this.maxTerminal = Math.max(1, Number(maxTerminal) || DEFAULT_MAX_TERMINAL_RUNS);
  }

  fileOf(runId) {
    const id = String(runId || '').trim();
    if (!RUN_ID_RE.test(id)) return null;
    return path.join(this.dir, `${id}.json`);
  }

  save(run) {
    const p = this.fileOf(run && run.id);
    if (!p) throw new Error(`Invalid workflow run id: ${run && run.id}`);
    const secrets = this.secrets();
    const outputs = run.outputs && Object.fromEntries(Object.entries(run.outputs).map(([id, v]) => [id, cleanResult(v, secrets)]));
    writeAtomicJson(p, { ...run, outputs, steps: cleanResult(run.steps, secrets), error: cleanResult(run.error, secrets) });
    if (TERMINAL_STATUSES.has(run && run.status)) {
      try {
        this.prune();
      } catch {
        /* best effort pruning */
      }
    }
    return run;
  }

  // Delete oldest completed/failed/cancelled runs when terminal count exceeds maxTerminal.
  // Never removes running, waiting_gate, waiting, or interrupted runs.
  prune(maxTerminal = this.maxTerminal) {
    const limit = Math.max(1, Number(maxTerminal) || this.maxTerminal);
    let files = [];
    try {
      files = fs.readdirSync(this.dir).filter((f) => f.endsWith('.json'));
    } catch {
      return 0;
    }
    if (files.length <= limit) return 0;
    const terminal = [];
    for (const f of files) {
      const full = path.join(this.dir, f);
      try {
        const run = JSON.parse(fs.readFileSync(full, 'utf8'));
        if (!run || typeof run !== 'object' || !TERMINAL_STATUSES.has(run.status)) continue;
        const ts = Number(run.endedAt || run.updatedAt || run.startedAt || 0);
        terminal.push({ full, ts, name: f });
      } catch {
        /* leave unreadable files untouched */
      }
    }
    if (terminal.length <= limit) return 0;
    terminal.sort((a, b) => b.ts - a.ts || b.name.localeCompare(a.name));
    let removed = 0;
    for (const item of terminal.slice(limit)) {
      try {
        fs.rmSync(item.full, { force: true });
        removed++;
      } catch {
        /* ignore locked file */
      }
    }
    return removed;
  }

  get(runId) {
    const p = this.fileOf(runId);
    if (!p) return null;
    try {
      const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }

  list({ sessionId = null, limit = 50 } = {}) {
    let files = [];
    try {
      files = fs.readdirSync(this.dir).filter((f) => f.endsWith('.json'));
    } catch {
      return [];
    }
    const out = [];
    for (const f of files) {
      try {
        const run = JSON.parse(fs.readFileSync(path.join(this.dir, f), 'utf8'));
        if (!run || typeof run !== 'object' || !run.id) continue;
        if (sessionId && run.sessionId !== sessionId) continue;
        out.push(run);
      } catch {
        /* skip corrupt entry */
      }
    }
    out.sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0));
    return limit > 0 ? out.slice(0, limit) : out;
  }

  remove(runId) {
    const p = this.fileOf(runId);
    if (!p || !fs.existsSync(p)) return false;
    fs.rmSync(p, { force: true });
    return true;
  }
}
