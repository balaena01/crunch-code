// Persistent disk storage for pipeline workflow runs (DATA_DIR/workflow-runs/<runId>.json).
// Uses atomic temp-file + rename writes (Windows-safe) so a crash never leaves a half-written run file.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR } from '../settings.js';

export const RUN_ID_RE = /^wr-[a-z0-9]{4,24}(?:-[a-z0-9]{2,12})?$/;

export function newRunId() {
  return `wr-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
}

function writeAtomicJson(filePath, value) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const data = `${JSON.stringify(value, null, 2)}\n`;
  const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmp, data, 'utf8');
    fs.renameSync(tmp, filePath);
  } catch (err) {
    // Windows fallback when destination is briefly locked or EPERM/EEXIST
    try {
      fs.copyFileSync(tmp, filePath);
      fs.rmSync(tmp, { force: true });
    } catch {
      try {
        fs.rmSync(tmp, { force: true });
      } catch {
        /* ignore cleanup error */
      }
      fs.writeFileSync(filePath, data, 'utf8');
    }
    if (err && err.code === 'ENOENT') throw err;
  }
}

export class WorkflowRunStore {
  constructor({ dir = path.join(DATA_DIR, 'workflow-runs') } = {}) {
    this.dir = dir;
  }

  fileOf(runId) {
    const id = String(runId || '').trim();
    if (!RUN_ID_RE.test(id)) return null;
    return path.join(this.dir, `${id}.json`);
  }

  save(run) {
    const p = this.fileOf(run && run.id);
    if (!p) throw new Error(`Invalid workflow run id: ${run && run.id}`);
    writeAtomicJson(p, run);
    return run;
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
