// The orchestrator host (retired RAID execution; retained for GUILD settings, roster/bench,
// ability stats, startup recovery of legacy runs, and read-only access to past RAID logs).
// Live multi-agent runs now use Swarm (server/swarm/) and LAB (server/lab/).

import fs from 'node:fs';
import path from 'node:path';
import { OrchStore } from './store.js';
import { Stats } from './stats.js';
import { saveRun, loadRun, loadWorker, listRunIds, snapshot, FINAL, RUN_ID, DISPATCH_ID } from './runlog.js';
import { benchMatcher, olderVersions, newestVersions } from './policy.js';
import { limitHolds } from '../usage.js';
import { canBackstage } from '../backstage.js';
import { cleanupRecorded, WORKTREES_DIR } from './worktree.js';
import { msg } from '../i18n.js';
import { httpError, sseHead, writeSSE } from '../sessions.js';
import { scratchDirOf } from '../tools.js';
export { textHistory, lastAnswer } from './util.js';

export class Orchestrator {
  // harnesses = the HarnessRegistry (backstage/roster checks); runner kept optional for caller compatibility
  constructor({ settings, harnesses, runner = null }) {
    this.settings = settings;
    this.harnesses = harnesses;
    this.runner = runner;
    this.store = new OrchStore({ resolveModel: (ref) => settings.resolve(ref), backstageOk: (ref) => canBackstage(settings.resolve(ref), (id) => harnesses.caps(id)) });
    this.stats = new Stats();
  }

  // ── the bench ──────────────────────────────────────────────────────────
  // an older version of a model ("Opus 4.8" when "Opus 5.5" is there, same provider) and the mock (canned
  // answers: a test double, not a worker) go on the bench by themselves, unless the user brought them back
  // (policy.unbenched). Called when the roster or policy reads the bench.
  syncBench() {
    const pol = this.store.policy;
    const on = benchMatcher(pol.bench);
    const back = new Set(pol.unbenched || []);
    const models = this.settings.models();
    const mocks = models.filter((m) => m.provider === 'mock').map((m) => m.ref);
    const add = [...olderVersions(models), ...mocks].filter((ref) => !on(ref) && !back.has(ref));
    if (!add.length) return pol;
    return this.store.setPolicy({ bench: [...pol.bench, ...add].slice(0, 100), autoBench: [...new Set([...(pol.autoBench || []), ...add])] });
  }

  // the policy from the page: a model that leaves the bench is remembered as brought back (it is not put back
  // by syncBench), a model that goes on it is forgotten from that list; one that leaves it is no longer one the
  // app benched (benched again by hand, it is the user's)
  setPolicy(body = {}) {
    if (!body || !Array.isArray(body.bench)) return this.store.setPolicy(body);
    const cur = this.store.policy;
    const refs = this.settings.models().map((m) => m.ref);
    const was = benchMatcher(cur.bench);
    const will = benchMatcher(body.bench);
    const back = new Set(cur.unbenched || []);
    const auto = new Set(cur.autoBench || []);
    for (const ref of refs) {
      if (was(ref) && !will(ref)) back.add(ref);
      if (will(ref)) back.delete(ref);
      if (!will(ref)) auto.delete(ref);
    }
    return this.store.setPolicy({ ...body, unbenched: [...back], autoBench: [...auto] });
  }

  // ── roster (models + profiles with their ability stats) ────────────────
  // benched: on the policy's bench (never picked by itself); a profile by its resolved model
  // newer: the newest version of the same name ({ ref, label }) when this one is older; autoBench: the app put it
  // on the bench because of that
  rosterModels(lang = 'ja', bench = this.store.policy.bench, autoBench = this.store.policy.autoBench || []) {
    const benched = benchMatcher(bench);
    const models = this.settings.models();
    const newest = newestVersions(models);
    const auto = new Set(autoBench);
    const held = limitHolds(models);
    return models.map((m) => ({
      modelRef: m.ref,
      label: m.label,
      providerLabel: m.providerLabel,
      harness: !!m.harness,
      // equipment: our loop, the mock, the harnesses that take MCP servers (a trial ACP agent when its CAPS say equip)
      equipWorks: !m.harness || ['claude-code', 'codex', 'grok', 'gemini'].includes(m.provider) || !!(this.harnesses && this.harnesses.caps && (this.harnesses.caps(m.provider) || {}).equip),
      ready: !!m.ready,
      reason: m.reason ? msg(lang, `reason.${m.reason}`) : '',
      efforts: m.efforts || null,
      vision: !!m.vision,
      benched: benched(m.ref),
      ...(newest.has(m.ref) ? { newer: newest.get(m.ref) } : {}),
      autoBench: benched(m.ref) && auto.has(m.ref),
      mock: m.provider === 'mock',
      ...(held(m.ref) ? { held: (({ until, minutes, scope, label }) => ({ until, minutes, scope, label }))(held(m.ref)) } : {}),
      stats: this.stats.summary('models', m.ref),
    }));
  }

  rosterProfiles(sessionModelRef = null, bench = this.store.policy.bench) {
    const benched = benchMatcher(bench);
    const { profiles } = this.store.profiles;
    return profiles.map((p) => {
      const resolvedModelRef = p.modelRef || sessionModelRef;
      return { ...p, sessionModel: !p.modelRef, resolvedModelRef, benched: benched(resolvedModelRef), stats: this.stats.summary('profiles', p.id) };
    });
  }

  roster({ sessionModelRef = null, lang = 'ja' } = {}) {
    const { bench, autoBench } = this.syncBench();
    return { models: this.rosterModels(lang, bench, autoBench), profiles: this.rosterProfiles(sessionModelRef, bench), types: this.store.catalog, defaultWorker: this.store.profiles.defaultWorker, sessionModelRef, bench };
  }

  // ── retired live RAID entry points ─────────────────────────────────────
  async run() {
    throw httpError(410, 'err.orch.raidRetired');
  }

  raidOf() {
    return null;
  }

  cancelTask() {
    throw httpError(410, 'err.orch.raidRetired');
  }

  // ── read-only compatibility for past RAID logs ─────────────────────────
  // GET /api/sessions/:id/orch returns null (no live RAID); a past run id returns its compact snapshot.
  snapshot(id) {
    if (!RUN_ID.test(String(id || ''))) return null;
    return snapshot(loadRun(String(id)));
  }

  readRun(runId) {
    return loadRun(runId);
  }

  runRecord(runId) {
    return this.readRun(runId);
  }

  readDispatch(runId, did) {
    if (!DISPATCH_ID.test(String(did))) return null;
    const w = loadWorker(runId, did);
    return w ? { events: w.events || [], outcome: w.outcome, label: w.label, taskId: w.taskId } : null;
  }

  dispatchEvents(runId, did) {
    return this.readDispatch(runId, did);
  }

  // GET /api/sessions/:id/orch/dispatches/:did/stream — read-only replay when ?run=rXXXXXX is passed, else stream.idle
  streamDispatch(sessionId, did, from, res, runId = null) {
    sseHead(res);
    const rec = runId && RUN_ID.test(String(runId)) ? loadRun(String(runId)) : null;
    const stored = rec && rec.sessionId === sessionId && DISPATCH_ID.test(String(did)) ? loadWorker(rec.id, did) : null;
    if (!stored) {
      writeSSE(res, { type: 'stream.idle' });
      res.end();
      return;
    }
    for (const ev of (stored.events || []).slice(Math.max(0, from | 0))) writeSSE(res, ev);
    writeSSE(res, { type: 'stream.end', outcome: stored.outcome, dispatchId: did });
    res.end();
  }

  // a past RAID worker's scratch folder for the WORKER LOG: only a run of this session, only the folder
  // name its dispatch recorded. → the folder, or null (another session's run, or an old run without one)
  scratchOf(sessionId, runId, did) {
    if (!DISPATCH_ID.test(String(did))) return null;
    const rec = this.readRun(String(runId));
    if (!rec || rec.sessionId !== sessionId) return null;
    const meta = (rec.dispatches || []).find((x) => x.id === did);
    const m = meta && /^(r[0-9a-f]{6})-(t\d{1,3}|int)$/.exec(String(meta.scratch || ''));
    if (!m || m[1] !== rec.id) return null;
    return path.join(scratchDirOf(sessionId), m[0]);
  }

  // on server start: legacy runs that were cut off are marked interrupted and their worktrees removed
  async recover() {
    const known = new Set();
    for (const id of listRunIds()) {
      known.add(id);
      const rec = loadRun(id);
      if (!rec) continue;
      const leftovers = (rec.git && rec.git.worktrees && rec.git.worktrees.length) || listDir(path.join(WORKTREES_DIR, id)).length > 0;
      if (FINAL.has(rec.status) && !leftovers) continue;
      const kept = await cleanupRecorded({ repo: rec.repo, record: rec.git || {}, runId: id });
      if (!FINAL.has(rec.status)) {
        rec.status = 'interrupted';
        rec.endedAt = Date.now();
      }
      rec.branchesKept = [...new Set([...(rec.branchesKept || []), ...kept])];
      saveRun(rec);
    }
    // folders under worktrees/ without a run record cannot be pruned through git; just remove them
    for (const d of listDir(WORKTREES_DIR)) if (!known.has(d)) await cleanupRecorded({ repo: null, record: {}, runId: d });
  }
}

function listDir(dir) {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}
