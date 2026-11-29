// Run records on disk: DATA_DIR/orchestrator/runs/<runId>/run.json + workers/<dispatchId>.json.
// run.json is rewritten at every milestone (small file); a worker transcript is written once,
// when its dispatch ends, with consecutive deltas merged.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ORCH_DIR, readJson, writeJson } from './store.js';

export const RUNS_DIR = path.join(ORCH_DIR, 'runs');
export const RUN_ID = /^r[0-9a-f]{6}$/;
export const DISPATCH_ID = /^[a-z]\d{1,4}$/;
export const FINAL = new Set(['done', 'failed', 'cancelled', 'aborted', 'interrupted']);

export const newRunId = () => `r${crypto.randomBytes(3).toString('hex')}`;
const runFile = (id) => path.join(RUNS_DIR, id, 'run.json');
const workerFile = (id, did) => path.join(RUNS_DIR, id, 'workers', `${did}.json`);

// merge consecutive text / thinking deltas so stored transcripts stay small
export function compact(events) {
  const out = [];
  for (const ev of events) {
    const last = out[out.length - 1];
    const delta = ev.type === 'thinking.delta' || ev.type === 'text.delta';
    if (delta && last && last.type === ev.type) last.text += ev.text;
    else out.push(delta ? { ...ev } : ev);
  }
  return out;
}

export function saveRun(rec) {
  if (!RUN_ID.test(rec.id)) return;
  writeJson(runFile(rec.id), rec);
}

export function loadRun(id) {
  if (!RUN_ID.test(String(id))) return null;
  return readJson(runFile(id), null);
}

export function saveWorker(runId, d) {
  if (!RUN_ID.test(runId) || !DISPATCH_ID.test(d.id)) return;
  writeJson(workerFile(runId, d.id), { id: d.id, taskId: d.taskId, attempt: d.attempt, modelRef: d.modelRef, label: d.label, outcome: d.outcome, startedAt: d.startedAt, endedAt: d.endedAt, events: compact(d.events) });
}

export function loadWorker(runId, did) {
  if (!RUN_ID.test(String(runId)) || !DISPATCH_ID.test(String(did))) return null;
  return readJson(workerFile(runId, did), null);
}

export function listRunIds() {
  try {
    return fs.readdirSync(RUNS_DIR).filter((d) => RUN_ID.test(d));
  } catch {
    return [];
  }
}

// run.json minus the big fields, for GET /api/sessions/:id/orch (joining a running session)
export function snapshot(rec) {
  if (!rec) return null;
  const { report, reviewInput, ...rest } = rec;
  return {
    ...rest,
    tasks: (rec.tasks || []).map(({ summary, ...t }) => ({ ...t, summary: summary ? String(summary).slice(0, 400) : '' })),
    report: report ? String(report).slice(0, 2000) : '',
  };
}
