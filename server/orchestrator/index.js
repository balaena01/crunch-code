// The orchestrator (PARTY / RAID). An orchestrated instruction is one session turn:
//   1. start     detect isolation (worktrees, or serial with a reason), write run.json
//   2. plan      the planner model (JSON), a workflow, or the player (authority Ⅲ); normalizePlan
//   3. select    the policy suggests a model per slot
//   4. form      Ⅰ AUTO fills the slots itself; Ⅱ DRAFT and Ⅲ MANUAL open the party gate
//   5. execute   the DAG scheduler runs worker dispatches (worktree per writer, retries, timeouts)
//   6. review    the reviewer judges each task → verdicts → ability stats
//   7. merge     successful branches → private `int` worktree (+ conflict integrator) → dirty check
//                → one merge_worktree BOSS → one --no-ff merge into the folder
//                (a folder that is not a git repository: the SAVE POINT, docs/internal/swarm-v3.md E-7. The folder
//                is recorded after the party is formed, the worktrees come from that record, and at the end the files
//                `int` changed are written back, only those the user did not change meanwhile)
//   8. cleanup   worktrees removed; merged branches deleted; failed branches with commits kept
//   9. report    the reviewer's report as text, orch.end, turn.end
// STOP aborts everything: the gate cancels, waiting BOSSes are denied, worktrees get a WIP commit
// and are removed, branches are kept. After a restart, recover() cleans up and marks the run
// interrupted.

import fs from 'node:fs';
import path from 'node:path';
import { OrchStore } from './store.js';
import { Stats } from './stats.js';
import { saveRun, loadRun, loadWorker, listRunIds, snapshot, FINAL, DISPATCH_ID } from './runlog.js';
import { benchMatcher, olderVersions, newestVersions } from './policy.js';
import { limitHolds } from '../usage.js';
import { canBackstage } from '../backstage.js';
import { cleanupRecorded, WORKTREES_DIR } from './worktree.js';
import { msg } from '../i18n.js';
import { httpError, sseHead, writeSSE } from '../sessions.js';
import { scratchDirOf } from '../tools.js';
import { retiredModel } from '../settings.js';
// a RAID (raid.js) and the small helpers (util.js) are in files of their own (Issue #8); the names other files
// import from here are exported from here as before
import { Raid } from './raid.js';
export { textHistory, lastAnswer } from './util.js';
export { REVIEW_SCHEMA } from './raid.js';

function keepAlive(res) {
  const hb = setInterval(() => {
    if (!res.writableEnded && !res.destroyed) res.write(': hb\n\n');
  }, 15000);
  res.on('close', () => clearInterval(hb));
}

export class Orchestrator {
  // runner = runTurn (server/index.js); harnesses = the HarnessRegistry (structured calls)
  constructor({ settings, harnesses, runner }) {
    this.settings = settings;
    this.harnesses = harnesses;
    this.runner = runner;
    this.store = new OrchStore({ resolveModel: (ref) => settings.resolve(ref), backstageOk: (ref) => canBackstage(settings.resolve(ref), (id) => harnesses.caps(id)) });
    this.stats = new Stats();
    this.raids = new Map(); // sessionId → Raid
  }

  // ── the bench ──────────────────────────────────────────────────────────
  // an older version of a model ("Opus 4.8" when "Opus 5.5" is there, same provider) and the mock (canned
  // answers: a test double, not a worker) go on the bench by themselves, unless the user brought them back
  // (policy.unbenched). Called when the roster, policy or RAID reads the bench.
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

  // ── one RAID = one turn ────────────────────────────────────────────────
  async run(opts) {
    const raid = new Raid(this, opts);
    // A retired worker or reviewer must not silently inherit the session model.
    const selected = new Set([raid.profiles.defaultWorker, raid.config.reviewerProfile]);
    for (const p of raid.profiles.profiles) {
      if (selected.has(p.id) && retiredModel(p.modelRef)) throw httpError(400, 'err.modelUnknown', { ref: p.modelRef });
    }
    this.raids.set(opts.s.id, raid);
    try {
      await raid.play();
    } finally {
      this.raids.delete(opts.s.id);
    }
  }

  // a session's running RAID (sessions.js askDesk: the desk), or null
  raidOf(sessionId) {
    return this.raids.get(sessionId) || null;
  }

  // GET /api/sessions/:id/orch
  snapshot(sessionId) {
    const raid = this.raids.get(sessionId);
    return raid ? snapshot(raid.rec) : null;
  }

  cancelTask(sessionId, taskId) {
    const raid = this.raids.get(sessionId);
    if (!raid) throw httpError(404, 'err.orch.noRun');
    return raid.cancelTask(taskId);
  }

  // GET /api/sessions/:id/orch/dispatches/:did/stream — like /stream: replay, stream.live, live, stream.end
  streamDispatch(sessionId, did, from, res) {
    const raid = this.raids.get(sessionId);
    const d = raid && raid.dispatches.get(did);
    sseHead(res);
    if (!d) {
      const runId = raid ? raid.id : null;
      const stored = runId && loadWorker(runId, did);
      if (!stored) {
        writeSSE(res, { type: 'stream.idle' });
        res.end();
        return;
      }
      for (const ev of (stored.events || []).slice(Math.max(0, from | 0))) writeSSE(res, ev);
      writeSSE(res, { type: 'stream.end', outcome: stored.outcome, dispatchId: did });
      res.end();
      return;
    }
    for (let i = Math.max(0, from | 0); i < d.events.length; i++) writeSSE(res, d.events[i]);
    if (d.closed) {
      writeSSE(res, { type: 'stream.end', outcome: d.outcome, dispatchId: d.id });
      res.end();
      return;
    }
    writeSSE(res, { type: 'stream.live', dispatchId: d.id, taskId: d.taskId, label: d.label, runId: raid.id });
    d.listeners.add(res);
    keepAlive(res);
    res.on('close', () => d.listeners.delete(res));
  }

  runRecord(runId) {
    for (const raid of this.raids.values()) if (raid.id === runId) return raid.rec;
    return loadRun(runId);
  }

  // a worker's scratch folder (Raid.workerScratch), for the WORKER LOG: only a run of this session, only the folder
  // name its dispatch recorded. → the folder, or null (another session's run, an old run without one)
  scratchOf(sessionId, runId, did) {
    if (!DISPATCH_ID.test(String(did))) return null;
    const rec = this.runRecord(String(runId));
    if (!rec || rec.sessionId !== sessionId) return null;
    const meta = (rec.dispatches || []).find((x) => x.id === did);
    const m = meta && /^(r[0-9a-f]{6})-(t\d{1,3}|int)$/.exec(String(meta.scratch || ''));
    if (!m || m[1] !== rec.id) return null;
    return path.join(scratchDirOf(sessionId), m[0]);
  }

  dispatchEvents(runId, did) {
    if (!DISPATCH_ID.test(String(did))) return null;
    for (const raid of this.raids.values()) {
      if (raid.id !== runId) continue;
      const d = raid.dispatches.get(did);
      if (d) return { events: d.events, outcome: d.outcome, label: d.label, taskId: d.taskId };
    }
    const w = loadWorker(runId, did);
    return w ? { events: w.events || [], outcome: w.outcome, label: w.label, taskId: w.taskId } : null;
  }

  // on server start: runs that were cut off are marked interrupted and their worktrees removed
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
