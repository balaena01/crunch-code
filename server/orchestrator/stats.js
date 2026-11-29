// Ability stats: how often each model (and each profile) succeeds per task type.
// DATA_DIR/stats.json:
//   { v:1, models:{ [modelRef]:{ byType:{ [type]: bucket } } }, profiles:{ [profileId]: same } }
//   bucket = { n, ok, fail, excused, ms, tok, last:[{t, ok, score, judgedBy, runId, taskId}] }
// n counts judged attempts (ok + fail). An excused failure (the user denied an approval) is kept
// apart and does not lower the rate. Rank and rate are computed, never stored.

import path from 'node:path';
import { DATA_DIR } from '../settings.js';
import { readJson, writeJson } from './store.js';

const FILE = path.join(DATA_DIR, 'stats.json');
const LAST = 8;

// same formula as web/js/radar.js: rate = (ok+1)/(n+2); ? when untried
export function rankOf(n = 0, ok = 0) {
  if (!n) return { rate: null, rank: '?' };
  const rate = (ok + 1) / (n + 2);
  const rank = rate >= 0.85 && n >= 5 ? 'S' : rate >= 0.7 ? 'A' : rate >= 0.55 ? 'B' : rate >= 0.4 ? 'C' : 'D';
  return { rate, rank };
}

const emptyBucket = () => ({ n: 0, ok: 0, fail: 0, excused: 0, ms: 0, tok: 0, last: [] });

export class Stats {
  constructor(file = FILE) {
    this.file = file;
  }

  load() {
    const v = readJson(this.file, null);
    return v && typeof v === 'object' ? { v: 1, models: v.models || {}, profiles: v.profiles || {} } : { v: 1, models: {}, profiles: {} };
  }

  bucket(kind, key, type) {
    const all = this.load()[kind] || {};
    const b = all[key] && all[key].byType && all[key].byType[type];
    return b ? { ...emptyBucket(), ...b } : emptyBucket();
  }

  // { ok, fail } totals over every type, for a prior when a type is untried
  totals(kind, key) {
    const all = this.load()[kind] || {};
    const by = (all[key] && all[key].byType) || {};
    let n = 0;
    let ok = 0;
    for (const b of Object.values(by)) {
      n += b.n || 0;
      ok += b.ok || 0;
    }
    return { n, ok };
  }

  // one judged attempt: counted for the model and for the profile that ran it
  record({ modelRef, profileId, type, success, excused = false, score = null, judgedBy = 'model', ms = 0, tokens = 0, runId = '', taskId = '' }) {
    const data = this.load();
    const add = (kind, key) => {
      if (!key) return;
      const ent = (data[kind][key] = data[kind][key] || { byType: {} });
      ent.byType = ent.byType || {};
      const b = (ent.byType[type] = { ...emptyBucket(), ...(ent.byType[type] || {}) });
      if (excused && !success) b.excused++;
      else {
        b.n++;
        if (success) b.ok++;
        else b.fail++;
        b.ms += Math.max(0, Math.round(ms));
        b.tok += Math.max(0, Math.round(tokens));
      }
      b.last = [{ t: Date.now(), ok: !!success, excused: !!(excused && !success), score, judgedBy, runId, taskId }, ...(b.last || [])].slice(0, LAST);
    };
    add('models', modelRef);
    add('profiles', profileId);
    writeJson(this.file, data);
  }

  // DELETE /api/orchestrator/stats?modelRef=… (or everything)
  reset(modelRef) {
    if (!modelRef) {
      writeJson(this.file, { v: 1, models: {}, profiles: {} });
      return;
    }
    const data = this.load();
    delete data.models[modelRef];
    writeJson(this.file, data);
  }

  // the raw file plus rate and rank per bucket (GET /api/orchestrator/stats)
  view() {
    const data = this.load();
    const deco = (group) => {
      const out = {};
      for (const [key, ent] of Object.entries(group)) {
        const byType = {};
        for (const [type, b] of Object.entries(ent.byType || {})) byType[type] = { ...b, ...rankOf(b.n, b.ok) };
        out[key] = { ...ent, byType, level: this.level(ent) };
      }
      return out;
    };
    return { v: 1, models: deco(data.models), profiles: deco(data.profiles) };
  }

  level(ent) {
    let ok = 0;
    for (const b of Object.values((ent && ent.byType) || {})) ok += b.ok || 0;
    return ok; // "Lv N" = total successes
  }

  // the RosterEntry.stats shape: { level, total:{n,ok}, byType:{type:{n,ok,rate,rank,avgMs,avgTok}} }
  summary(kind, key) {
    const ent = (this.load()[kind] || {})[key] || { byType: {} };
    const byType = {};
    let n = 0;
    let ok = 0;
    for (const [type, b] of Object.entries(ent.byType || {})) {
      n += b.n || 0;
      ok += b.ok || 0;
      const r = rankOf(b.n, b.ok);
      byType[type] = { n: b.n || 0, ok: b.ok || 0, excused: b.excused || 0, rate: r.rate, rank: r.rank, avgMs: b.n ? Math.round(b.ms / b.n) : null, avgTok: b.n ? Math.round(b.tok / b.n) : null, last: (b.last || []).slice(0, 5) };
    }
    return { level: ok, total: { n, ok }, byType };
  }
}
