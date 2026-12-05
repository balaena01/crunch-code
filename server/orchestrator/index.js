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
import { newRunId, saveRun, loadRun, saveWorker, loadWorker, listRunIds, snapshot, FINAL, DISPATCH_ID, RUNS_DIR } from './runlog.js';
import { PLAN_SCHEMA, SPECIFY_SCHEMA, PLANNER_SYSTEM, BRIEF_MAX, plannerPrompt, specifyPrompt, normalizePlan, fallbackPlan, expandWorkflow, hasCycle, addLevels, addFileDeps, commitTitle } from './planner.js';
import { askJson } from './structured.js';
import { assign, nextCandidate, providerOf, benchMatcher, raidBench, olderVersions, newestVersions } from './policy.js';
import { nearLimit, limitHolds } from '../usage.js';
import { canBackstage } from '../backstage.js';
import { runDag } from './scheduler.js';
import { newDispatch, workerPrompt, runDispatch, endDispatchStreams, summaryOf } from './worker.js';
import { detect, dirtyFiles, Worktrees, cleanupRecorded, WORKTREES_DIR } from './worktree.js';
import { requestApproval, checkProhibited } from '../approvals.js';
import { contentText } from '../tokens.js';
import { msg } from '../i18n.js';
import { httpError, sseHead, writeSSE } from '../sessions.js';
import { replyRules } from '../prompt.js';
import { scratchDirOf } from '../tools.js';
import { noteHarnessSession } from '../media.js';
import { INTEGRATE } from './catalog.js';
import { Witness } from '../kernel/witness.js';
import { formatKernelLog } from '../kernel/gate.js';
import { recordKernelRun } from '../kernel/stats.js';
import { normPath } from '../kernel/index.js';
import { folderRefusal, savepointLimits, prepareSavePoint, recordSavePoint, dropSavePoint, writeBackPlan, writeBack, titanDetails, closeSavePoint, savepointEnd, pruneSavePoints, isLive, LINK_DIRS } from '../swarm/savepoint.js';

const short = (s, n) => {
  const a = Array.from(String(s == null ? '' : s).replace(/\s+/g, ' ').trim());
  return a.length > n ? `${a.slice(0, n - 1).join('')}…` : a.join('');
};
const clone = (v) => JSON.parse(JSON.stringify(v));
const TERMINAL = new Set(['completed', 'failed', 'blocked', 'cancelled']);
class Abort extends Error {}

// our own loop's conversation (OpenAI-shaped messages: tool calls, tool results, pictures) as plain text messages a
// model can read with no tools defined: the newest first kept, up to max characters. Used when the session's own
// agent plans a RAID (the harnesses continue their own conversation instead)
export function textHistory(messages, max = 60000) {
  const out = [];
  for (const m of Array.isArray(messages) ? messages : []) {
    if (!m || !m.role) continue;
    if (m.role === 'tool') {
      const prev = out[out.length - 1];
      const line = `[tool result${m.name ? ` of ${m.name}` : ''}] ${String(contentText(m.content) || '').slice(0, 1500)}`;
      if (prev && prev.role === 'assistant') prev.content += `\n${line}`;
      else out.push({ role: 'assistant', content: line });
      continue;
    }
    if (m.role !== 'user' && m.role !== 'assistant') continue;
    let text = String(contentText(m.content) || '');
    if (m.role === 'assistant' && Array.isArray(m.tool_calls)) for (const c of m.tool_calls) text += `\n[tool call] ${(c.function && c.function.name) || '?'} ${String((c.function && c.function.arguments) || '').slice(0, 400)}`;
    if (text.trim()) out.push({ role: m.role, content: text });
  }
  let left = max;
  const kept = [];
  for (let i = out.length - 1; i >= 0 && left > 0; i--) {
    const c = out[i].content.length > left ? `…${out[i].content.slice(-left)}` : out[i].content;
    kept.unshift({ role: out[i].role, content: c });
    left -= c.length;
  }
  return kept;
}

// a worker's last steps as short lines (the desk's status): tool calls and results, errors, the end of its text
function lastLines(events, n = 5) {
  const out = [];
  let text = '';
  for (const e of events || []) {
    if (e.type === 'text.delta') text += e.text || '';
    else if (e.type === 'tool.call') out.push(`→ ${e.name} ${short(e.args || '', 100)}`);
    else if (e.type === 'tool.result') out.push(`  ${e.ok === false ? '✗' : '✓'} ${short(e.summary || '', 100)}`);
    else if (e.type === 'error') out.push(`✗ ${short(e.message || '', 160)}`);
    else if (e.type === 'turn.start') text = '';
  }
  const said = text.trim().split(/\r?\n/).filter((l) => l.trim()).slice(-1)[0];
  if (said) out.push(`“${short(said, 160)}”`);
  return out.slice(-n);
}

// the last answer of the session's agent (the mock planner shows it reached the plan)
export function lastAnswer(messages) {
  for (let i = (messages || []).length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m && m.role === 'assistant') {
      const text = String(contentText(m.content) || '').trim();
      if (text) return text.slice(0, 2000);
    }
  }
  return '';
}

export const REVIEW_SCHEMA = {
  type: 'object',
  required: ['verdicts'],
  properties: {
    report: { type: 'string' },
    verdicts: { type: 'array', items: { type: 'object', required: ['taskId', 'success'], properties: { taskId: { type: 'string' }, success: { type: 'boolean' }, score: { type: 'number' }, reason: { type: 'string' }, merge: { type: 'boolean' } } } },
  },
};
const REVIEW_SYSTEM = 'You are the reviewer of a Crunch Code RAID. Judge each task against its spec, then write the report for the user. Answer with one JSON object only.';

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
  // (policy.unbenched). Called when the roster, the policy or a RAID
  // reads it. → the policy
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

// ── a RAID ─────────────────────────────────────────────────────────────
class Raid {
  constructor(orch, { s, run, content, display, model, effort, replyLang, uiLang, emit, signal, openGate, mode, equipFor }) {
    this.o = orch;
    this.equipFor = equipFor || (() => null); // (folder) → the session's equipment kit for a worker there
    this.s = s;
    this.turn = run;
    this.emitS = emit;
    this.signal = signal;
    this.openGateFn = openGate;
    this.mode = mode;
    this.sessionId = s.id;
    this.replyLang = replyLang;
    this.lang = uiLang === 'en' ? 'en' : 'ja';
    // the report is part of the AI's answer: it follows the reply language (ja / en), not the UI
    this.rlang = replyLang && replyLang.mode === 'fixed' ? (replyLang.lang.id === 'ja' ? 'ja' : 'en') : this.lang;
    this.model = model;
    this.effort = effort;
    this.runner = orch.runner;
    this.config = orch.store.config;
    this.profiles = orch.store.profiles;
    this.policy = orch.syncBench();
    this.objective = contentText(content).trim() || String((display && display.text) || '').trim();
    this.title = short((display && display.text) || this.objective, 160);
    this.id = newRunId();
    const orchSet = s.orch || {};
    this.authority = [1, 2, 3].includes(orchSet.authority) ? orchSet.authority : this.config.authority;
    this.dispatches = new Map();
    this.dseq = 0;
    this.pseq = 0;
    this.gseq = 0;
    this.tasks = [];
    this.tokens = { in: 0, out: 0 };
    this.wt = null;
    this.iso = null;
    this.sp = null; // the SAVE POINT (a folder that is not a git repository; setupSavePoint)
    this.spWanted = false;
    this.spOut = null; // its write-back: { status, n, files, deleted, skipped, note? }
    this.spWritten = [];
    this.levelsStarted = new Set();
    this.sessionChain = Promise.resolve(); // the session's own agent: one turn at a time (useSession)
    this.brief = ''; // what every worker and the reviewer must know, written by the session's agent (plan)
    this.rec = {
      v: 1,
      id: this.id,
      sessionId: s.id,
      turnId: run.turnId,
      objective: this.title,
      authority: this.authority,
      status: 'planning',
      startedAt: Date.now(),
      endedAt: null,
      workspace: s.workspace,
      repo: null,
      isolation: null,
      isolationReason: null,
      branch: '',
      baseCommit: null,
      dirty: 0,
      plan: { source: null, summary: '', workflowId: null },
      tasks: this.tasks,
      dispatches: [],
      merge: { status: 'none', tasks: [] },
      git: { worktrees: [], branches: [], junctions: [] },
      branchesKept: [],
      tokens: this.tokens,
      report: '',
      statsDelta: [],
    };
  }

  emit(ev) {
    this.emitS(ev);
  }

  save() {
    saveRun(this.rec);
  }

  phaseOf(task) {
    return task.phase || `L${task.level}`;
  }

  checkAbort() {
    if (this.signal.aborted) throw new Abort('aborted');
  }

  typeDef(id) {
    return this.o.store.typeDef(id) || { id, icon: '◆', writes: false, rank: 2, role: '' };
  }

  policyCtx() {
    return {
      profiles: this.profiles,
      policy: this.policy,
      sessionModelRef: this.s.modelRef,
      models: this.o.settings.models(),
      stats: this.o.stats,
      providerLimits: this.config.providerLimits,
      typeDef: (id) => this.o.store.typeDef(id),
      resolve: (ref) => this.o.settings.resolve(ref),
      nearLimit: nearLimit(this.o.settings.models()),
      held: limitHolds(this.o.settings.models()),
    };
  }

  defaultProfile() {
    return this.profiles.profiles.find((p) => p.id === this.profiles.defaultWorker) || this.profiles.profiles[0];
  }

  // a harness model says which harness it runs on ("Default (recommended)" alone is ambiguous)
  modelLabel(ref) {
    const m = this.o.settings.resolve(ref);
    if (!m) return String(ref || '?');
    return m.provider === 'harness' ? `${m.providerLabel} · ${m.label}` : m.label;
  }

  memberLabel(t) {
    return `${this.typeDef(t.type).icon} ${t.id} · ${t.slot && t.slot.modelRef ? this.modelLabel(t.slot.modelRef) : t.slot && t.slot.benched ? '🪑' : '?'}`;
  }

  // ── the whole run ───────────────────────────────────────────────────
  async play() {
    this.emit({ type: 'turn.start' });
    try {
      await this.start();
      const form = await this.formParty();
      if (!form) return await this.endCancelled();
      if (this.spWanted && !(await this.setupSavePoint(form))) return await this.endCancelled('err.swarm.sp.cancelled');
      await this.execute(form);
      this.checkAbort();
      await this.review();
      this.checkAbort();
      this.recordStats();
      await this.merge();
      await this.cleanup();
      await this.endWitness();
      this.endReport();
    } catch (err) {
      await this.endWitness().catch(() => {});
      if (this.signal.aborted || err instanceof Abort) {
        await this.stopCleanup();
        return;
      }
      await this.failRun(err);
    }
  }

  // ── 1. start ────────────────────────────────────────────────────────
  async start() {
    const iso = await detect(this.s.workspace);
    // a folder that is not a git repository: the writers work in parallel on a SAVE POINT of it (E-7), made once the
    // party is formed and a task writes (setupSavePoint). Not in READ mode, nor in a folder a SAVE POINT refuses (the
    // top of a drive, the home folder, the data folder): there the writers take turns in the folder
    if (iso.isolation === 'serial' && iso.isolationReason === 'notRepo' && this.mode() !== 'read' && !folderRefusal(this.s.workspace)) {
      iso.isolation = 'savepoint';
      this.spWanted = true;
    }
    this.iso = iso;
    Object.assign(this.rec, { repo: iso.repo, isolation: iso.isolation, isolationReason: iso.isolationReason, branch: iso.branch || '', baseCommit: iso.baseCommit, dirty: (iso.dirty || []).length, sub: iso.sub || '' });
    if (iso.isolation === 'worktree') this.wt = new Worktrees({ repo: iso.repo, runId: this.id, record: this.rec.git, linkIgnoredDirs: this.config.linkIgnoredDirs, hooks: this.config.workerCommitHooks });
    this.save();
    this.emit({ type: 'orch.start', run: { id: this.id, objective: this.title, authority: this.authority, isolation: iso.isolation, isolationReason: iso.isolationReason, branch: iso.branch || '', dirty: (iso.dirty || []).length } });
  }

  // E-7: the SAVE POINT, once the party is formed: the folder recorded in DATA_DIR/savepoints/<run id> (over the limits
  // of GUILD → SETTINGS, the SAVE POINT check comes first), and the worktrees made from that record, as in a repository.
  // No task writes: no SAVE POINT. git fails: the writers take turns in the folder, as before E-7.
  // → false when the user stopped at the SAVE POINT check
  async setupSavePoint({ tasks }) {
    this.spWanted = false;
    const toSerial = () => {
      this.iso.isolation = 'serial';
      this.rec.isolation = 'serial';
      this.save();
    };
    if (!tasks.some((t) => t.writes)) {
      toSerial();
      return true;
    }
    const limits = savepointLimits(this.config.swarm || {});
    const links = Array.isArray(this.config.linkIgnoredDirs) && this.config.linkIgnoredDirs.length ? this.config.linkIgnoredDirs : LINK_DIRS;
    let prep = null;
    try {
      prep = await prepareSavePoint({ id: this.id, folder: this.s.workspace, sessionId: this.sessionId, limits, links, emit: (ev) => this.emit(ev), signal: this.signal });
      if (prep.cancelled) {
        this.checkAbort();
        return false;
      }
      const made = await recordSavePoint(prep, { kind: 'raid', sessionId: this.sessionId, links, days: limits.days });
      this.sp = prep.sp;
      this.emit(made);
    } catch (err) {
      if (prep && prep.sp) dropSavePoint(prep.sp);
      this.checkAbort();
      toSerial();
      this.emit({ type: 'notice', message: msg(this.lang, 'orch.warn.spFailed', { message: short((err && err.message) || err, 200) }) });
      return true;
    }
    const sp = this.sp;
    this.wt = new Worktrees({ repo: sp.gitDir, runId: this.id, record: this.rec.git, linkIgnoredDirs: sp.linked, linkFrom: sp.folder });
    Object.assign(this.iso, { repo: sp.gitDir, baseCommit: sp.base, branch: '' });
    Object.assign(this.rec, { repo: sp.gitDir, baseCommit: sp.base, savepoint: sp.id });
    this.save();
    // 5 per folder at most (the oldest last action first; this one is running)
    try {
      pruneSavePoints({ days: limits.days, live: isLive });
    } catch {
      /* the next prune */
    }
    return true;
  }

  // what a worker in a worktree of the SAVE POINT must know (worker.js workerPrompt)
  spNote(ws) {
    return this.sp && ws.root ? { folder: this.sp.folder, ...this.sp.note } : null;
  }

  warnings(plan) {
    const w = [];
    const n = this.rec.dirty;
    if (this.iso.isolation === 'worktree' && n) w.push(msg(this.lang, 'orch.warn.dirty', { n }));
    if (this.iso.isolation === 'serial') w.push(msg(this.lang, `orch.warn.serial.${this.iso.isolationReason || 'noGit'}`));
    if (this.mode() === 'read') w.push(msg(this.lang, 'orch.warn.readOnly'));
    if (plan && plan.source === 'fallback') w.push(msg(this.lang, 'orch.warn.fallback'));
    return w;
  }

  // ── 2. plan ─────────────────────────────────────────────────────────
  normalize(raw) {
    return normalizePlan(raw, { catalog: this.o.store.catalog, maxTasks: this.config.maxTasks, readOnly: this.mode() === 'read' });
  }

  async plan({ hint = null, workflowId = null } = {}) {
    const wf = workflowId ? this.o.store.workflow(workflowId, this.s.workspace) : null;
    if (wf) {
      const tasks = this.normalize(expandWorkflow(wf, this.objective));
      const ct = await this.specify(tasks);
      return { tasks, source: 'workflow', summary: wf.title, workflowId: wf.id, commitTitle: ct };
    }
    const readOnly = this.mode() === 'read';
    const workflows = this.o.store.workflows(this.s.workspace);
    // written by the session's own agent, in its conversation with the user (askSession)
    const prompt = plannerPrompt({ objective: this.objective, catalog: this.o.store.catalog, maxTasks: this.config.maxTasks, isolation: this.iso.isolation, workflows, workspace: this.s.workspace, readOnly, hint, fromSession: true, note: this.takeNote() });
    const r = await this.askSession('plan', { prompt, schema: PLAN_SCHEMA, mockInput: { objective: this.objective, readOnly, maxTasks: this.config.maxTasks, hint, context: lastAnswer(this.s.messages.slice(0, this.turn.mark)) } });
    this.checkAbort();
    if (r.value && r.value.workflowId && !hint) {
      const picked = this.o.store.workflow(r.value.workflowId, this.s.workspace);
      if (picked) return this.plan({ workflowId: picked.id });
    }
    if (r.value) return { tasks: this.normalize(r.value.tasks), source: r.source, summary: short(r.value.summary || '', 200), brief: String(r.value.brief || '').trim().slice(0, BRIEF_MAX), workflowId: null, commitTitle: commitTitle(r.value.commitTitle) };
    return { tasks: this.normalize(fallbackPlan(this.objective, { readOnly })), source: 'fallback', summary: '', workflowId: null, commitTitle: null };
  }

  // empty specs (workflow tasks, the player's own tasks) are written by the planner, with the English commit
  // titles the tasks lack. → the English commit title for the whole RAID, or null
  async specify(tasks) {
    const missing = tasks.filter((t) => !String(t.spec || '').trim());
    if (!missing.length) return null;
    const r = await this.askSession('specify', { prompt: specifyPrompt({ objective: this.objective, tasks, fromSession: true, brief: this.brief }), schema: SPECIFY_SCHEMA, mockInput: { objective: this.objective, tasks: missing } });
    this.checkAbort();
    if (!this.brief && r.value && r.value.brief) {
      this.brief = String(r.value.brief).trim().slice(0, BRIEF_MAX);
      this.rec.plan.brief = this.brief;
    }
    const got = new Map(((r.value && r.value.tasks) || []).map((x) => [String(x.id), x]));
    for (const t of missing) {
      const x = got.get(t.id);
      t.spec = x && x.spec ? String(x.spec).slice(0, 6000) : `${t.title}: ${short(this.objective, 1500)}`;
      if (x && Array.isArray(x.files) && !t.files.length) t.files = x.files.map(String).slice(0, 30);
      if (x && x.acceptance && !t.acceptance) t.acceptance = String(x.acceptance).slice(0, 1000);
      const ct = x && !t.commitTitle ? commitTitle(x.commitTitle) : null;
      if (ct) t.commitTitle = ct;
    }
    addFileDeps(tasks);
    return commitTitle(r.value && r.value.commitTitle);
  }

  setPlan(plan) {
    // commitTitle: the English title of the merge commit (null: the commit uses the instruction's first line);
    // brief: what the session's agent wrote for everyone who never saw the conversation
    if (plan.brief) this.brief = plan.brief;
    this.rec.plan = { source: plan.source, summary: plan.summary || '', brief: this.brief, workflowId: plan.workflowId || null, commitTitle: plan.commitTitle || null };
    this.save();
    this.emit({ type: 'orch.plan', tasks: clone(plan.tasks), source: plan.source, summary: plan.summary || '', brief: this.brief });
  }

  // the session's own agent, in its own conversation with the user (it plans the RAID: the workers and the reviewer
  // never see that conversation, so it writes what they need into the plan). One at a time with the desk
  // (useSession): both continue the same conversation
  askSession(purpose, { prompt, schema, mockInput }) {
    return this.useSession(() => this.ask(purpose, { system: PLANNER_SYSTEM, prompt, schema, mockInput, session: true }));
  }

  // the session's conversation is used by one turn at a time: the plan, then each question at the desk
  // (sessions.js askDesk), in the order they came
  useSession(fn) {
    const p = this.sessionChain.then(fn, fn);
    this.sessionChain = p.then(
      () => {},
      () => {},
    );
    return p;
  }

  // the last RAID's result the session's agent (a harness: its own conversation) has not heard yet; heard once
  takeNote() {
    const n = this.s.raidNote;
    if (!n || !this.model || this.model.provider !== 'harness') return '';
    this.s.raidNote = null;
    return `<system-reminder>\n${n.text}\n</system-reminder>`;
  }

  // ── the desk: the RAID as words for the session's agent (sessions.js askDesk), built from what the run keeps (no
  // model). pendings: the session's waiting approvals (a worker's BOSS carries worker.taskId)
  deskStatus(pendings = []) {
    const time = (ms) => (ms >= 60000 ? `${Math.floor(ms / 60000)}m${String(Math.round((ms % 60000) / 1000)).padStart(2, '0')}s` : `${Math.round(ms / 1000)}s`);
    const lines = [
      `# RAID status (Crunch Code, ${new Date().toISOString().slice(11, 19)} UTC)`,
      'A party of other agents is working on the user\'s request right now; the user asks you about it. Answer from this status; read the files below for details. Do not change anything: the party is still working.',
      `- Run ${this.id}: ${this.rec.status} · authority ${['', 'I AUTO', 'II DRAFT', 'III MANUAL'][this.authority] || this.authority} · ${this.iso ? this.iso.isolation : '?'}${this.rec.branch ? ` on ${this.rec.branch}` : ''}`,
      `- The user's request: ${short(this.objective, 400)}`,
    ];
    if (this.rec.plan && this.rec.plan.summary) lines.push(`- Plan: ${short(this.rec.plan.summary, 300)}`);
    if (this.brief) lines.push(`- Your brief (start): ${short(this.brief, 600)}`);
    const waits = [];
    if (this.rec.status === 'forming') waits.push('the user, on PARTY SELECT (the plan is not started yet)');
    for (const p of pendings) waits.push(`a BOSS (approval) for ${p.worker && p.worker.taskId ? p.worker.taskId : 'the run'}: ${p.tool || '?'} ${short(p.target || '', 120)}`);
    if (this.rec.merge && this.rec.merge.status && this.rec.merge.status !== 'none') waits.push(`merge: ${this.rec.merge.status}`);
    if (waits.length) lines.push(`- Waiting for: ${waits.join('; ')}`);
    lines.push('', '## Tasks');
    if (!this.tasks.length) lines.push('(no tasks yet)');
    for (const t of this.tasks) {
      const did = (t.attempts || [])[t.attempts.length - 1];
      const d = did ? this.dispatches.get(did) : null;
      const model = (t.finalSlot || t.slot || {}).modelRef;
      const ms = d ? (d.endedAt || Date.now()) - d.startedAt : 0;
      const verdict = t.verdict ? ` · review: ${t.verdict.success ? 'ok' : 'not ok'}${t.verdict.reason ? ` (${short(t.verdict.reason, 120)})` : ''}` : '';
      lines.push(`- ${t.id} · ${t.type} · ${short(t.title, 80)} — ${t.status}${verdict}${model ? ` · ${this.modelLabel(model)}` : ''}${(t.attempts || []).length ? ` · attempt ${t.attempts.length}` : ''}${ms ? ` · ${time(ms)}` : ''}${t.files && t.files.length ? ` · files: ${t.files.slice(0, 6).join(', ')}` : ''}`);
      if (d) {
        const tail = lastLines(d.events, 5);
        if (tail.length) lines.push(...tail.map((l) => `    ${l}`));
        if (d.cwd) lines.push(`    folder: ${d.cwd}${d.scratch ? ` · scratch: ${d.scratch}` : ''}`);
      }
    }
    lines.push('', `Finished workers' transcripts: ${path.join(RUNS_DIR, this.id, 'workers')} (one JSON file per dispatch, written when it ends).`);
    return lines.join('\n');
  }

  // what the workers and the reviewer get as the objective: the user's message and the brief from the conversation
  goal() {
    return this.brief ? `${this.objective}\n\n## Brief (from the conversation this RAID came from)\n${this.brief}` : this.objective;
  }

  // a planner / reviewer call: a small transcript of its own (p1, v1 …), approvals answered READ. session: the
  // session's own agent and model, continuing its conversation (askSession)
  async ask(purpose, { system, prompt, schema, mockInput, session = false }) {
    const profId = purpose === 'review' ? this.config.reviewerProfile : null;
    const prof = profId ? this.o.store.profile(profId) : null;
    let model = session ? this.model : this.o.settings.resolve((prof && prof.modelRef) || this.s.modelRef);
    if (!model || !model.ready) model = this.model;
    const effort = prof ? prof.effort : this.effort;
    const id = `${purpose === 'review' ? 'v' : 'p'}${++this.pseq}`;
    const label = `${purpose === 'review' ? '👁 REVIEWER' : '📋 PLAN'} · ${this.modelLabel(model.ref)}`;
    // the conversation it continues: a harness by its id (the newest one: a repair round continues the first), our
    // loop by its earlier messages as text
    const cont = {};
    if (session && model.provider === 'harness') {
      cont.resume = () => (this.s.harnessSessions || {})[model.harness] || null;
      cont.onSession = (hid) => {
        if (hid) noteHarnessSession(this.s, model.harness, hid);
      };
    } else if (session && model.provider !== 'mock') cont.history = textHistory(this.s.messages.slice(0, this.turn.mark));
    const aux = { id, taskId: purpose, attempt: 1, modelRef: model.ref, label, events: [], listeners: new Set(), outcome: null, startedAt: Date.now(), endedAt: null, closed: false };
    const worker = { taskId: purpose, dispatchId: id, type: purpose, attempt: 1, modelRef: model.ref, label };
    this.dispatches.set(id, aux);
    const record = (ev) => {
      const e = { t: Date.now(), ...ev };
      if (e.type === 'turn.end') delete e.messages;
      e.seq = aux.events.length;
      aux.events.push(e);
      for (const res of aux.listeners) writeSSE(res, e);
      if (e.type === 'usage') this.addTokens(e);
    };
    const args = (o) => ({
      ...o,
      id: `${id}.${o.id}`,
      scope: this.sessionId,
      mode: 'read', // a planner / reviewer never writes: every ask is an AUTO DODGE
      autoReason: 'role:read',
      signal: o.signal || this.signal,
      details: { ...(o.details || {}), worker, note: [label, o.details && o.details.note].filter(Boolean).join(' · ') },
      emit: (ev) => {
        const e = { ...ev, worker };
        record(e);
        this.emit(e);
      },
    });
    const approve = (o) => requestApproval(args(o));
    approve.check = (o) => checkProhibited(args(o)); // the prohibitions that stop reading a path

    try {
      const r = await askJson({ deps: { harnesses: this.o.harnesses }, model, effort, purpose, system: [system, '', ...replyRules(this.replyLang)].join('\n'), prompt, schema, signal: this.signal, workspace: this.s.workspace, emit: record, approve, mockInput, replyLang: this.replyLang, ...cont });
      aux.outcome = r.value ? 'completed' : 'failed';
      return r;
    } catch (err) {
      aux.outcome = this.signal.aborted ? 'aborted' : 'failed';
      if (this.signal.aborted) throw new Abort('aborted');
      record({ type: 'error', message: short((err && err.message) || err, 300) });
      return { value: null, source: 'fallback', errors: [String((err && err.message) || err)] };
    } finally {
      aux.endedAt = Date.now();
      aux.closed = true;
      saveWorker(this.id, aux);
      endDispatchStreams(aux);
    }
  }

  addTokens(u) {
    this.tokens.in += Number(u.prompt) || 0;
    this.tokens.out += Number(u.completion) || 0;
  }

  // ── 3/4. select + form ──────────────────────────────────────────────
  async formParty() {
    let plan = this.authority === 3 ? { tasks: [], source: 'user', summary: '', workflowId: null } : await this.plan({ workflowId: (this.s.orch || {}).workflowId || null });
    this.setPlan(plan);
    if (this.authority === 1) {
      const { slots } = assign(plan.tasks, this.policyCtx(), { lang: this.lang, fill: true, bumpRR: (type) => this.o.store.bumpRoundRobin(type) });
      this.fillMissingSlots(plan.tasks, slots);
      this.rec.status = 'running';
      // a task left without a model (everyone benched) shows as an empty slot in the formation
      this.emit({ type: 'orch.party', auto: true, tasks: clone(plan.tasks), slots: clone(slots.filter((s) => s.modelRef)) });
      return { tasks: plan.tasks, slots };
    }
    this.rec.status = 'forming';
    this.save();
    for (;;) {
      const { slots, suggestions } = assign(plan.tasks, this.policyCtx(), { lang: this.lang, fill: false });
      const answer = await this.gate(plan, slots, suggestions);
      this.checkAbort();
      if (answer.action === 'cancel') return null;
      if (answer.action === 'replan') {
        plan = await this.plan({ hint: answer.hint, workflowId: answer.workflowId });
        this.setPlan(plan);
        continue;
      }
      if (answer.needsSpecify) {
        const ct = await this.specify(answer.tasks);
        if (ct && !this.rec.plan.commitTitle) this.rec.plan.commitTitle = ct;
      }
      this.fillMissingSlots(answer.tasks, answer.slots);
      this.rec.status = 'running';
      return { tasks: answer.tasks, slots: answer.slots };
    }
  }

  // a task nobody could take (no eligible model) goes to the default worker: on its own model when
  // that one is ready, else on the session model. A benched model is never picked this way: when
  // both are benched the slot gets no model, and runTask fails the task with orch.reason.benched
  fillMissingSlots(tasks, slots) {
    const def = this.defaultProfile();
    const benched = raidBench(this.policy.bench, this.s.modelRef, limitHolds(this.o.settings.models()), this.policy.autoBench);
    const own = def.modelRef && this.o.settings.resolve(def.modelRef);
    const ref = [own && own.ready ? def.modelRef : null, this.s.modelRef].find((r) => r && !benched(r)) || null;
    for (const t of tasks) {
      if (slots.some((s) => s.taskId === t.id)) continue;
      if (ref) slots.push({ taskId: t.id, profileId: def.id, modelRef: ref, effort: def.effort || null, assignedBy: 'policy', reason: msg(this.lang, 'orch.reason.fallback') });
      else slots.push({ taskId: t.id, profileId: def.id, modelRef: null, effort: null, assignedBy: 'policy', reason: msg(this.lang, 'orch.reason.benched'), benched: true });
    }
  }

  gatePublic(plan, slots, suggestions) {
    const manualStart = this.authority === 3 && plan.source === 'user';
    return {
      runId: this.id,
      authority: this.authority,
      objective: this.title,
      tasks: manualStart ? [] : clone(plan.tasks),
      slots: manualStart ? [] : clone(slots),
      suggestions: manualStart ? {} : suggestions,
      roster: { models: this.o.rosterModels(this.lang, this.policy.bench), profiles: this.o.rosterProfiles(this.s.modelRef, this.policy.bench), defaultWorker: this.profiles.defaultWorker },
      catalog: this.o.store.catalog,
      workflows: this.o.store.workflows(this.s.workspace).map((w) => ({ id: w.id, title: w.title, description: w.description, source: w.source, phases: w.phases })),
      warnings: this.warnings(plan),
      isolation: this.iso.isolation,
      isolationReason: this.iso.isolationReason,
      plannerSource: plan.source,
      summary: plan.summary || '',
      brief: this.brief || '',
    };
  }

  gate(plan, slots, suggestions) {
    const id = `g${++this.gseq}`;
    const pub = { gateId: id, ...this.gatePublic(plan, slots, suggestions) };
    return this.openGateFn({ id, kind: 'party', public: pub, validate: (body) => this.validateGate(body, plan) });
  }

  // the party gate's answer → { action, tasks?, slots?, hint?, workflowId? }; throws 400 (gate stays open)
  validateGate(body = {}, plan) {
    const action = body.action;
    if (!['start', 'cancel', 'replan'].includes(action)) throw httpError(400, 'err.orch.action');
    if (action === 'cancel') return { action };
    const wfId = body.workflowId ? String(body.workflowId) : null;
    if (wfId && !this.o.store.workflow(wfId, this.s.workspace)) throw httpError(400, 'err.orch.workflowUnknown', { id: wfId });
    if (action === 'replan') return { action, hint: short(body.hint || '', 600) || null, workflowId: wfId };
    let tasks;
    let pinnedByWorkflow = false;
    if (Array.isArray(body.tasks)) tasks = this.userTasks(body.tasks, plan.tasks);
    else if (wfId && wfId !== plan.workflowId) {
      tasks = this.normalize(expandWorkflow(this.o.store.workflow(wfId, this.s.workspace), this.objective));
      pinnedByWorkflow = true;
    } else tasks = clone(plan.tasks);
    if (!tasks.length) throw httpError(400, 'err.orch.noTasks');
    if (tasks.length > this.config.maxTasks) throw httpError(400, 'err.orch.tooManyTasks', { max: this.config.maxTasks });
    const idMap = tasks._idMap || new Map(tasks.map((t) => [t.id, [t.id]]));
    const slots = [];
    for (const raw of Array.isArray(body.slots) ? body.slots : []) {
      if (!raw || typeof raw !== 'object') continue;
      for (const tid of idMap.get(String(raw.taskId)) || []) {
        if (slots.some((s) => s.taskId === tid)) continue;
        slots.push(this.checkSlot(raw, tasks.find((t) => t.id === tid)));
      }
    }
    if (pinnedByWorkflow) {
      // the player picked a workflow and started at once: the policy fills what is left
      const { slots: auto } = assign(tasks, this.policyCtx(), { lang: this.lang, fill: true, existing: slots });
      slots.splice(0, slots.length, ...auto);
    }
    const missing = tasks.find((t) => !slots.some((s) => s.taskId === t.id));
    if (missing) throw httpError(400, 'err.orch.slotMissing', { task: `${missing.id} ${missing.title}` });
    delete tasks._idMap;
    return { action, tasks, slots, workflowId: wfId, needsSpecify: tasks.some((t) => !String(t.spec || '').trim()) };
  }

  // the player's own pick: a benched model is fine here (the bench only stops automatic picks)
  checkSlot(raw, task) {
    const profile = raw.profileId ? this.o.store.profile(String(raw.profileId)) : this.defaultProfile();
    if (!profile) throw httpError(400, 'err.orch.profileUnknown', { id: String(raw.profileId), field: task.id });
    const ref = raw.modelRef ? String(raw.modelRef) : profile.modelRef || this.s.modelRef;
    const m = this.o.settings.resolve(ref);
    if (!m) throw httpError(400, 'err.modelUnknown', { ref });
    if (!m.ready) throw httpError(400, 'err.orch.modelNotReady', { model: m.label });
    if (task.writes && profile.tools === false) throw httpError(400, 'err.orch.noTools', { task: task.id });
    const effort = raw.effort && m.efforts && m.efforts.includes(raw.effort) ? raw.effort : null;
    return { taskId: task.id, profileId: profile.id, modelRef: ref, effort, assignedBy: 'user', reason: '' };
  }

  // the player's board (authority Ⅱ edits, authority Ⅲ) → tasks t1…; client ids like n1 are fine
  // an edited planned task (same id) keeps its expected files and acceptance unless they are sent, and its English
  // commit title while its title stays the same
  userTasks(list, planned = []) {
    const catalog = this.o.store.catalog;
    const known = new Map(catalog.map((t) => [t.id, t]));
    const readOnly = this.mode() === 'read';
    const idMap = new Map();
    const out = [];
    const total = list.reduce((a, t) => a + Math.min(4, Math.max(1, Number((t && t.count) || 1) | 0)), 0);
    if (total > this.config.maxTasks) throw httpError(400, 'err.orch.tooManyTasks', { max: this.config.maxTasks });
    for (const raw of list) {
      if (!raw || typeof raw !== 'object') continue;
      const def = known.get(raw.type);
      if (!def) throw httpError(400, 'err.orch.typeUnknown', { type: String(raw.type) });
      const count = Math.min(4, Math.max(1, Number(raw.count || 1) | 0));
      const was = (raw.id != null && planned.find((t) => t.id === String(raw.id) && t.type === def.id)) || {};
      const keepCommit = was.commitTitle && short(raw.title || '', 80) === was.title ? { commitTitle: was.commitTitle } : {};
      const ids = [];
      for (let c = 0; c < count; c++) {
        const id = `t${out.length + 1}`;
        ids.push(id);
        out.push({
          id,
          type: def.id,
          ...keepCommit,
          title: short(raw.title || `${def.label || def.id}${count > 1 ? ` ${c + 1}` : ''}`, 80),
          spec: String(raw.spec || '').slice(0, 6000),
          acceptance: String(raw.acceptance != null ? raw.acceptance : was.acceptance || '').slice(0, 1000),
          files: (Array.isArray(raw.files) ? raw.files : was.files || []).map((f) => String(f).replace(/\\/g, '/')).slice(0, 30),
          dependsOn: (Array.isArray(raw.dependsOn) ? raw.dependsOn : []).map(String),
          writes: !!def.writes && !readOnly,
          level: 0,
          status: 'pending',
        });
      }
      if (raw.id != null) idMap.set(String(raw.id), ids);
    }
    for (const t of out) {
      const deps = [];
      for (const d of t.dependsOn) {
        const to = idMap.get(d) || (out.some((x) => x.id === d) && !idMap.has(d) ? [d] : null);
        if (!to) throw httpError(400, 'err.orch.depUnknown', { task: t.id, dep: d });
        deps.push(...to.filter((x) => x !== t.id));
      }
      t.dependsOn = [...new Set(deps)];
    }
    if (hasCycle(out)) throw httpError(400, 'err.orch.cycle');
    addLevels(out);
    addFileDeps(out);
    out._idMap = idMap.size ? idMap : new Map(out.map((t) => [t.id, [t.id]]));
    return out;
  }

  // ── 5. execute ──────────────────────────────────────────────────────
  async execute({ tasks, slots }) {
    for (const t of tasks) {
      t.slot = slots.find((s) => s.taskId === t.id);
      t.status = 'pending';
      t.attempts = [];
      t.verdict = null;
      t.branchFinal = null;
      t.commits = 0;
      t.summary = '';
      t.result = null;
    }
    this.tasks.splice(0, this.tasks.length, ...tasks);
    this.save();
    // the kernel (kernel/, proved in Lean) through the gate: shadow (default) watches every move and RAID runs
    // as before without a kernel; enforced waits for each yes and stops when the kernel is missing or dies
    this.witness = null;
    try {
      this.witness = await Witness.open({
        mode: this.kernelMode(),
        leaseMs: this.config.kernelLeaseMs || 10 * 60 * 1000,
        onExpire: (taskId, did) => this.kernelExpired(taskId, did),
        onFatal: (err) => this.kernelFatal(err),
        // a refused move as it happens: the arena raises the rule's shield
        onReject: (r) => this.emit({ type: 'orch.kernel.refused', move: r.move, error: r.error, taskId: r.note || null }),
      });
    } catch (err) {
      throw new Error(this.kernelFatal(err));
    }
    if (this.witness) {
      try {
        await this.witness.post(this.tasks);
      } catch (err) {
        throw new Error(this.kernelFatal(err));
      }
    }
    this.emit({ type: 'workflow.start', workflow: this.raidWorkflow() });
    const limits = this.config.providerLimits || {};
    await this.runTasks(limits);
    if (this.fatal) throw new Error(this.fatal);
  }

  kernelMode() {
    const m = process.env.CRUNCH_KERNEL_MODE || this.config.kernelMode;
    return m === 'enforced' ? 'enforced' : 'shadow';
  }

  // enforced mode: the kernel is gone, so nothing more runs unchecked: stop every worker, fail the RAID
  kernelFatal(err) {
    if (!this.fatal) {
      this.fatal = msg(this.lang, 'orch.kernel.down', { why: short((err && err.message) || String(err), 200) });
      for (const d of this.dispatches.values()) if (!d.endedAt && d.ac) d.ac.abort();
    }
    return this.fatal;
  }

  // enforced mode: a worker stayed silent past its lease; the kernel took the task back, stop the worker
  kernelExpired(taskId, did) {
    const d = this.dispatches.get(did);
    if (!d || d.endedAt) return;
    d.timedOut = true;
    d.error = 'kernel: the lease ran out';
    d.events.push({ t: Date.now(), type: 'notice', level: 'warn', message: 'kernel: the lease ran out, the worker was stopped', seq: d.events.length });
    if (d.ac) d.ac.abort();
  }

  // a witness step: true when accepted, false when refused (enforced); a dead kernel stops the RAID
  async kernelStep(fn) {
    try {
      const r = await fn();
      return r === undefined ? true : r;
    } catch (err) {
      if (err && err.code === 'kernelRefused') return false;
      throw new Error(this.kernelFatal(err));
    }
  }

  // the kernel's verdict on the run: every move checked, and its view of each task the same as RAID's
  async endWitness() {
    const w = this.witness;
    this.witness = null;
    if (!w) return;
    const k = await w.finish(this.tasks);
    // every move and answer, for replaying the run into a fresh kernel (scripts/kernel-replay.mjs)
    try {
      fs.writeFileSync(path.join(RUNS_DIR, this.id, 'kernel.jsonl'), formatKernelLog(k.version, k.log));
    } catch {
      /* the record still says what happened */
    }
    delete k.log;
    recordKernelRun(k);
    this.rec.kernel = k;
    this.save();
    this.emit({ type: 'orch.kernel', checked: k.checked, rejected: k.rejected, mismatches: k.mismatches.length, theorems: k.theorems.length, ...(k.broken ? { broken: k.broken } : {}), ...(k.rejects.length ? { first: k.rejects[0] } : {}) });
  }

  async runTasks(limits) {
    await runDag({
      tasks: this.tasks,
      maxParallel: this.config.maxParallel,
      serial: this.iso.isolation === 'serial',
      signal: this.signal,
      providerOf: (t) => providerOf(t.slot.modelRef),
      limitOf: (p) => limits[p] || limits['*'] || 3,
      runTask: (t) => this.runTask(t),
      onStatus: (t, note) => this.onTaskStatus(t, note),
    });
  }

  raidWorkflow() {
    const levels = [...new Set(this.tasks.map((t) => t.level))].sort((a, b) => a - b);
    const phases = levels.map((l, i) => ({ id: `L${l}`, title: `PHASE ${i + 1}`, members: this.tasks.filter((t) => t.level === l).map((t) => ({ id: t.id, label: this.memberLabel(t) })) }));
    phases.push({ id: 'REVIEW', title: 'REVIEW', members: [{ id: '@review', label: '👁 REVIEW' }] });
    phases.push({ id: 'MERGE', title: 'MERGE', members: [{ id: '@merge', label: '⛙ MERGE TITAN' }] });
    return { id: this.id, title: 'RAID', phases };
  }

  onTaskStatus(t, note) {
    if (this.witness) this.witness.taskStatus(t.id, t.status);
    if (t.status === 'ready' || t.status === 'dispatched') return; // dispatched is told by dispatch() with its id
    this.emit({ type: 'orch.task', taskId: t.id, status: t.status, ...(note ? { note } : {}) });
    if (TERMINAL.has(t.status)) {
      const d = this.dispatches.get(t.attempts && t.attempts[t.attempts.length - 1]);
      this.emit({ type: 'workflow.update', id: this.id, phaseId: this.phaseOf(t), memberId: t.id, status: t.status === 'completed' ? 'done' : 'failed', note: t.status === 'completed' ? '' : t.status, ...(d ? { tokens: Math.round(d.usage.completion || d.tokEst) } : {}) });
      const level = this.tasks.filter((x) => x.level === t.level);
      if (level.every((x) => TERMINAL.has(x.status))) this.emit({ type: 'workflow.update', id: this.id, phaseId: this.phaseOf(t), status: level.some((x) => x.status === 'completed') ? 'done' : 'failed' });
    }
    this.save();
  }

  cancelTask(taskId) {
    const t = this.tasks.find((x) => x.id === taskId);
    if (!t) throw httpError(404, 'err.orch.taskUnknown', { id: taskId });
    if (TERMINAL.has(t.status)) return false;
    t.cancelRequested = true;
    if (t.status === 'pending' || t.status === 'ready') {
      t.status = 'cancelled';
      this.onTaskStatus(t, 'user');
      return true;
    }
    const d = this.dispatches.get(t.attempts[t.attempts.length - 1]);
    if (d && !d.endedAt) {
      d.cancelled = true;
      d.ac.abort();
    }
    return true;
  }

  // attempts for one task: retried on the policy's next candidate up to maxAttempts
  async runTask(t) {
    const tried = [];
    let slot = t.slot;
    if (!slot || !slot.modelRef) {
      // nobody may take it (fillMissingSlots: every candidate is benched): fail without a dispatch
      t.failNote = (slot && slot.reason) || msg(this.lang, 'orch.reason.benched');
      t.status = 'failed';
      this.onTaskStatus(t, t.failNote);
      return 'failed';
    }
    for (let attempt = 1; attempt <= this.config.maxAttempts; attempt++) {
      if (this.signal.aborted || t.cancelRequested) return 'cancelled';
      const d = await this.dispatch(t, slot, attempt);
      if (d.outcome === 'completed') {
        t.branchFinal = d.branch;
        t.commits = d.commits || 0;
        t.summary = summaryOf(d.answer, 1500);
        t.result = d.result;
        t.finalSlot = slot;
        return 'completed';
      }
      if (d.outcome === 'aborted' || d.outcome === 'cancelled' || t.cancelRequested) return 'cancelled';
      tried.push({ profileId: slot.profileId, modelRef: slot.modelRef });
      if (attempt < this.config.maxAttempts) {
        const next = nextCandidate(t, this.policyCtx(), tried);
        slot = next ? { ...next, taskId: t.id } : slot;
      }
      t.result = d.result;
      t.summary = summaryOf(d.answer, 1500) || d.error || '';
    }
    return 'failed';
  }

  // the nearest writing tasks behind t (through read-only ones): their branches are t's base
  writingAncestors(t, seen = new Set()) {
    const out = [];
    for (const id of t.dependsOn) {
      if (seen.has(id)) continue;
      seen.add(id);
      const dep = this.tasks.find((x) => x.id === id);
      if (!dep) continue;
      if (dep.writes && dep.branchFinal && dep.commits > 0) out.push(dep);
      else out.push(...this.writingAncestors(dep, seen));
    }
    return out;
  }

  async prepareWorkspace(t, attempt, name) {
    const sub = this.iso.sub || '';
    if (!this.wt) return { cwd: this.s.workspace, branch: null, base: null, root: null };
    const deps = this.writingAncestors(t);
    if (t.writes) {
      const w = await this.wt.addBranch({ name, base: deps.length ? deps[0].branchFinal : this.iso.baseCommit, merges: deps.slice(1).map((d) => d.branchFinal), who: name });
      return { cwd: path.join(w.path, sub), branch: w.branch, base: w.base, root: w.path, notes: w.notes };
    }
    if (deps.length) {
      const w = await this.wt.addView({ name, base: deps[0].branchFinal, merges: deps.slice(1).map((d) => d.branchFinal) });
      return { cwd: path.join(w.path, sub), branch: null, base: w.base, root: w.path, notes: w.notes };
    }
    return { cwd: this.s.workspace, branch: null, base: null, root: null }; // read-only, nothing to see yet
  }

  earlierFor(t) {
    let budget = 8000;
    const out = [];
    for (const id of t.dependsOn) {
      const dep = this.tasks.find((x) => x.id === id);
      if (!dep || dep.status !== 'completed') continue;
      const summary = short(dep.summary, Math.max(200, Math.min(1500, budget)));
      budget -= summary.length;
      out.push({ id: dep.id, type: dep.type, status: (dep.result && dep.result.status) || 'done', summary });
    }
    return out;
  }

  siblingsOf(t) {
    return this.tasks.filter((x) => x !== t && x.writes && x.level === t.level && x.files && x.files.length).map((x) => ({ id: x.id, files: x.files }));
  }

  // a worker's scratch folder: DATA_DIR/scratch/<session id>/<run id>-<task id> (the integrator: <run id>-int).
  // It sits inside the session's own scratch folder, so it is removed with the session, like that one
  // (sessions.js). Retries of a task share it. Made when the worker starts; null when it cannot be made
  workerScratch(key) {
    const dir = path.join(scratchDirOf(this.sessionId), `${this.id}-${key}`);
    try {
      fs.mkdirSync(dir, { recursive: true });
      return dir;
    } catch {
      return null;
    }
  }

  // one dispatch: workspace → prompt → runner → commit → transcript. `integrate` runs the
  // conflict resolver in the int worktree instead of a fresh one
  async dispatch(t, slot, attempt, integrate = null) {
    const id = `d${++this.dseq}`;
    const profile = this.o.store.profile(slot.profileId) || this.defaultProfile();
    let model = this.o.settings.resolve(slot.modelRef);
    if (!model || !model.ready) model = this.model;
    const task = integrate ? { ...t, type: INTEGRATE.id, writes: true, phase: 'MERGE' } : t;
    const def = integrate ? INTEGRATE : this.typeDef(t.type);
    const label = `${def.icon} ${t.id} · ${this.modelLabel(model.ref)}`;
    const name = integrate ? null : attempt > 1 ? `${t.id}-a${attempt}` : t.id;
    let ws;
    let setupError = null;
    try {
      ws = integrate ? { cwd: integrate.cwd, branch: null, base: null, root: integrate.root } : await this.prepareWorkspace(t, attempt, name);
    } catch (err) {
      setupError = short(err.message, 300);
      ws = { cwd: this.s.workspace, branch: null, base: null, root: null };
    }
    const d = newDispatch({ id, task, attempt, slot: { ...slot, modelRef: model.ref }, profile, model, label, cwd: ws.cwd, branch: ws.branch, base: ws.base });
    d.member = integrate ? '@merge' : t.id;
    d.root = ws.root;
    this.dispatches.set(id, d);
    if (!integrate) t.attempts.push(id);
    const meta = { id, taskId: t.id, type: task.type, attempt, modelRef: model.ref, profileId: profile.id, label, outcome: null, tokens: { in: 0, out: 0 }, ms: 0, startedAt: d.startedAt, endedAt: null, branch: ws.branch, commits: 0, denied: [] };
    this.rec.dispatches.push(meta);
    this.save();
    this.emit({ type: 'orch.task', taskId: t.id, status: 'dispatched', dispatchId: id, attempt, modelRef: model.ref, ...(integrate ? { note: 'integrate' } : {}) });
    if (this.fatal && !setupError) setupError = this.fatal;
    if (this.witness && !integrate && !setupError) {
      try {
        const g = await this.witness.dispatched(t.id, id, task.writes ? ws.root || ws.cwd : null);
        if (!g.ok) setupError = `kernel refused: ${g.error}`;
      } catch (err) {
        setupError = this.kernelFatal(err);
      }
    }
    if (!integrate && !this.levelsStarted.has(t.level)) {
      this.levelsStarted.add(t.level);
      this.emit({ type: 'workflow.update', id: this.id, phaseId: this.phaseOf(t), status: 'running' });
    }
    if (setupError) {
      d.error = setupError;
      d.outcome = 'failed';
      d.endedAt = Date.now();
      d.events.push({ t: Date.now(), type: 'error', message: setupError, seq: 0 });
    } else {
      d.scratch = this.workerScratch(integrate ? 'int' : t.id);
      if (d.scratch) meta.scratch = path.basename(d.scratch); // the WORKER LOG lists its files (scratchOf)
      // the objective: the user's message and the brief the session's agent wrote (workers never see the conversation)
      const prompt = workerPrompt({ task, def, profile, objective: this.goal(), cwd: ws.cwd, branch: ws.branch, isolation: this.iso.isolation, siblings: integrate ? [] : this.siblingsOf(t), earlier: integrate ? [] : this.earlierFor(t), conflicts: integrate ? integrate.conflicts : [], savepoint: this.spNote(ws) });
      await runDispatch(this, d, { ...prompt, worker: { taskId: t.id, attempt, type: task.type, writes: task.writes, objective: this.objective, conflicts: integrate ? integrate.conflicts : [] } });
    }
    // commit what the worker changed (a WIP commit after STOP); the integrator's merge is
    // committed by the merge step instead
    if (this.wt && d.branch && d.root) {
      const stopped = d.outcome === 'aborted';
      const c = await this.wt.commit(d.root, `${stopped ? 'WIP (stopped) ' : ''}${t.id}: ${t.commitTitle || short(t.title, 60)}`, `${t.id} · ${model.label}`);
      if (c.error) d.events.push({ t: Date.now(), type: 'notice', level: 'warn', message: `commit failed: ${c.error}`, seq: d.events.length });
      d.commits = await this.wt.count(d.base, d.branch);
    }
    if (this.witness && !integrate) {
      try {
        const r = await this.witness.dispatchEnd(t.id, id, d.outcome);
        // enforced: a result the kernel refused (its lease ran out, someone else holds the task) does not count
        if (!r.ok && d.outcome === 'completed') {
          d.outcome = 'failed';
          d.error = `kernel refused the result: ${r.error}`;
        }
      } catch (err) {
        d.outcome = 'failed';
        d.error = this.kernelFatal(err);
      }
    }
    this.addTokens(d.usage);
    if (d.usage.prompt || d.usage.completion) this.emit({ type: 'usage', prompt: d.usage.prompt, completion: d.usage.completion, cacheHit: d.usage.cacheHit || null, reasoning: null, worker: d.worker });
    Object.assign(meta, { outcome: d.outcome, tokens: { in: d.usage.prompt, out: d.usage.completion }, ms: d.endedAt - d.startedAt, endedAt: d.endedAt, commits: d.commits || 0, denied: d.denied.slice(0, 10), error: d.error || null });
    this.emit({ type: 'orch.dispatch.end', dispatchId: id, taskId: t.id, outcome: d.outcome, tokens: { in: d.usage.prompt, out: d.usage.completion }, ms: d.endedAt - d.startedAt });
    d.closed = true;
    saveWorker(this.id, d);
    endDispatchStreams(d);
    this.save();
    return d;
  }

  // ── 6. review ───────────────────────────────────────────────────────
  async review() {
    this.rec.status = 'reviewing';
    this.save();
    this.emit({ type: 'orch.review' });
    this.emit({ type: 'workflow.update', id: this.id, phaseId: 'REVIEW', status: 'running' });
    this.emit({ type: 'workflow.update', id: this.id, phaseId: 'REVIEW', memberId: '@review', status: 'running' });
    const judged = this.tasks.filter((t) => t.status === 'completed');
    for (const t of this.tasks) {
      if (t.status === 'failed') t.verdict = { success: false, score: 0, reason: short((this.dispatches.get(t.attempts[t.attempts.length - 1]) || {}).error || t.failNote || t.status, 200), judgedBy: 'runtime' };
    }
    let report = '';
    if (judged.length) {
      const prompt = await this.reviewPrompt(judged);
      const r = await this.ask('review', { system: REVIEW_SYSTEM, prompt, schema: REVIEW_SCHEMA, mockInput: { objective: this.objective, tasks: judged.map((t) => ({ id: t.id, type: t.type, title: t.title, outcome: 'completed', result: t.result })) } });
      this.checkAbort();
      const got = new Map(((r.value && r.value.verdicts) || []).map((v) => [String(v.taskId), v]));
      for (const t of judged) {
        const v = got.get(t.id);
        if (v) t.verdict = { success: !!v.success, score: Math.max(0, Math.min(1, Number(v.score) || (v.success ? 0.8 : 0.2))), reason: short(v.reason || '', 240), judgedBy: 'model', ...(typeof v.merge === 'boolean' ? { merge: v.merge } : {}) };
        else {
          const partial = t.result && t.result.status === 'partial';
          t.verdict = { success: !partial, score: partial ? 0.5 : 0.7, reason: (t.result && t.result.reason) || '', judgedBy: 'fallback' };
        }
      }
      report = r.value && r.value.report ? String(r.value.report) : '';
    }
    for (const t of this.tasks) if (t.verdict) this.emit({ type: 'orch.verdict', taskId: t.id, success: t.verdict.success, score: t.verdict.score, reason: t.verdict.reason, judgedBy: t.verdict.judgedBy });
    this.reviewReport = report;
    this.emit({ type: 'workflow.update', id: this.id, phaseId: 'REVIEW', memberId: '@review', status: 'done' });
    this.emit({ type: 'workflow.update', id: this.id, phaseId: 'REVIEW', status: 'done' });
    this.save();
  }

  // spec, outcome, summary, RESULT, name-status, a capped diff (12 KB per task, 48 KB in all),
  // denied approvals and the last command results — per task
  async reviewPrompt(judged) {
    let diffBudget = 48 * 1024;
    const parts = [
      '# Judge the RAID results',
      '',
      '## Objective',
      this.goal(),
      '',
      '## How to judge',
      '- success: true when the task did what its spec asks and the work looks correct. A read-only task succeeds when its findings answer its spec.',
      '- score: 0 to 1. reason: one short sentence.',
      '- merge: false when a writing task ran but its change must not be merged.',
      '- report: the answer to the user about the whole RAID: what was done, what was not, what to check next.',
      '',
      '## Tasks',
    ];
    for (const t of judged) {
      const d = this.dispatches.get(t.attempts[t.attempts.length - 1]) || {};
      parts.push('', `### ${t.id} · ${t.type} — ${t.title}`, `Spec: ${short(t.spec, 1500)}`, `Outcome: completed${t.result ? ` · RESULT: ${t.result.status} — ${t.result.reason}` : ' · no RESULT line'}`, `Summary: ${short(t.summary, 1500) || '(none)'}`);
      if (t.writes && this.wt && d.base && t.branchFinal) {
        const ns = await this.wt.nameStatus(d.base, t.branchFinal);
        parts.push(`Changed files:\n${ns || '(none)'}`);
        if (diffBudget > 0 && ns) {
          const diff = await this.wt.diff(d.base, t.branchFinal, Math.min(12 * 1024, diffBudget));
          diffBudget -= diff.length;
          parts.push('Diff:', '```diff', diff, '```');
        }
      }
      parts.push(`Denied approvals: ${(d.denied || []).join(', ') || 'none'}`);
      if (d.cmds && d.cmds.length) parts.push(`Last commands: ${d.cmds.map((c) => `${c.call} → ${c.ok ? 'ok' : 'failed'} (${c.summary})`).join('; ')}`);
    }
    parts.push('', '## Answer', 'One JSON object: {"verdicts": [{"taskId": "t1", "success": true, "score": 0.9, "reason": "...", "merge": true}], "report": "..."}');
    return parts.join('\n');
  }

  // each final verdict counts once; earlier failed attempts count as runtime failures; STOP and
  // cancelled attempts do not count; a failure after a denied approval is excused
  recordStats() {
    const touched = new Map();
    const before = (ref, type) => {
      const key = `${ref}|${type}`;
      if (!touched.has(key)) touched.set(key, { modelRef: ref, type, before: this.o.stats.bucket('models', ref, type) });
    };
    for (const t of this.tasks) {
      const ds = t.attempts.map((id) => this.dispatches.get(id)).filter(Boolean);
      ds.forEach((d, i) => {
        const final = i === ds.length - 1;
        const base = { modelRef: d.modelRef, profileId: d.profile.id, type: t.type, ms: (d.endedAt || 0) - d.startedAt, tokens: d.usage.completion || d.tokEst, runId: this.id, taskId: t.id };
        if (!final) {
          if (d.outcome !== 'failed' && d.outcome !== 'timeout') return;
          before(d.modelRef, t.type);
          this.o.stats.record({ ...base, success: false, excused: d.denied.length > 0, judgedBy: 'runtime' });
          return;
        }
        if (!t.verdict || d.outcome === 'aborted' || d.outcome === 'cancelled') return;
        before(d.modelRef, t.type);
        this.o.stats.record({ ...base, success: t.verdict.success, excused: !t.verdict.success && d.denied.length > 0, score: t.verdict.score, judgedBy: t.verdict.judgedBy });
      });
    }
    const view = (b) => {
      const n = b.n || 0;
      const rate = n ? (b.ok + 1) / (n + 2) : null;
      const rank = !n ? '?' : rate >= 0.85 && n >= 5 ? 'S' : rate >= 0.7 ? 'A' : rate >= 0.55 ? 'B' : rate >= 0.4 ? 'C' : 'D';
      return { rank, rate: rate == null ? null : Math.round(rate * 100) / 100, n };
    };
    this.rec.statsDelta = [...touched.values()].map((x) => ({ modelRef: x.modelRef, label: this.modelLabel(x.modelRef), type: x.type, before: view(x.before), after: view(this.o.stats.bucket('models', x.modelRef, x.type)) }));
    this.save();
  }

  // ── 7. merge ────────────────────────────────────────────────────────
  setMerge(m) {
    this.rec.merge = m;
    this.save();
    this.emit({ type: 'orch.merge', ...m });
  }

  async merge() {
    this.rec.status = 'merging';
    const winners = this.tasks.filter((t) => t.writes && t.status === 'completed' && t.verdict && t.verdict.success && t.verdict.merge !== false && t.commits > 0).sort((a, b) => a.level - b.level || Number(a.id.slice(1)) - Number(b.id.slice(1)));
    this.merged = [];
    const mergeMember = (status, note = '') => {
      this.emit({ type: 'workflow.update', id: this.id, phaseId: 'MERGE', memberId: '@merge', status, ...(note ? { note } : {}) });
      if (status !== 'running') this.emit({ type: 'workflow.update', id: this.id, phaseId: 'MERGE', status });
    };
    if (!this.wt || !winners.length) {
      this.setMerge({ status: 'none', tasks: [] });
      mergeMember('done', this.wt ? 'nothing to merge' : 'serial');
      return;
    }
    // the kernel: one merger at a time, holding merge:<repo>; only tasks the kernel has as done get merged
    if (this.witness) {
      const ok = await this.kernelStep(() => this.witness.mergeBegin(`merge:${normPath(this.iso.repo)}`));
      if (!ok) {
        this.setMerge({ status: 'blocked-kernel', tasks: [] });
        mergeMember('failed', 'kernel');
        return;
      }
      if (this.witness.enforced) winners.splice(0, winners.length, ...winners.filter((t) => this.witness.isDone(t.id)));
      if (!winners.length) {
        await this.kernelStep(() => this.witness.mergeEnd());
        this.setMerge({ status: 'none', tasks: [] });
        mergeMember('done', 'nothing to merge');
        return;
      }
    }
    try {
      await this.mergeWinners(winners, mergeMember);
    } finally {
      if (this.witness) await this.kernelStep(() => this.witness.mergeEnd());
    }
  }

  async mergeWinners(winners, mergeMember) {
    this.emit({ type: 'workflow.update', id: this.id, phaseId: 'MERGE', status: 'running' });
    mergeMember('running', `⛙ ${winners.length}`);
    const int = await this.wt.addBranch({ name: 'int', base: this.iso.baseCommit, who: 'int' });
    this.int = int;
    const conflicts = [];
    let resolved = false;
    for (const t of winners) {
      // the planner's English commit title; without one (an old run, the mock, a failed plan) the task's title
      const r = await this.wt.merge(int.path, t.branchFinal, `Crunch Code: merge ${t.id} (${t.commitTitle || short(t.title, 50)})`, `${t.id} merge`);
      if (r.ok) {
        this.merged.push(t);
        continue;
      }
      if (this.config.resolveConflicts && !this.signal.aborted) {
        const d = await this.dispatch(t, t.finalSlot || t.slot, 1, { cwd: path.join(int.path, this.iso.sub || ''), root: int.path, conflicts: r.conflicts });
        if (d.outcome === 'completed') {
          const fin = await this.wt.finishMerge(int.path, r.conflicts, `${t.id} integrator`);
          if (fin.ok) {
            this.merged.push(t);
            conflicts.push({ taskId: t.id, files: r.conflicts, resolved: true });
            resolved = true;
            continue;
          }
        }
      }
      await this.wt.abortMerge(int.path);
      t.mergeStatus = 'conflict';
      conflicts.push({ taskId: t.id, files: r.conflicts, resolved: false });
    }
    this.checkAbort();
    const allResolved = conflicts.every((c) => c.resolved);
    const base = { tasks: this.merged.map((t) => t.id), ...(conflicts.length ? { conflicts: conflicts.map(({ taskId, files }) => ({ taskId, files })), resolved: allResolved } : {}) };
    if (!this.merged.length) {
      this.setMerge({ status: 'conflict', ...base });
      mergeMember('failed', 'conflict');
      return;
    }
    if (this.sp) return this.writeBackInt(int, base, { conflicts, resolved }, mergeMember);
    // no auto-stash: when the RAID changed a file that is uncommitted in the folder, stop here
    const changed = await this.wt.changedFiles(this.iso.baseCommit, int.branch);
    const dirtyNow = await dirtyFiles(this.iso.repo);
    const overlap = changed.filter((f) => dirtyNow.includes(f));
    if (overlap.length) {
      this.setMerge({ status: 'blocked-dirty', ...base, files: overlap.slice(0, 20) });
      mergeMember('failed', 'blocked-dirty');
      return;
    }
    this.setMerge({ status: 'pending', ...base });
    const stat = await this.wt.diffStat(this.iso.baseCommit, int.branch);
    const dels = await this.wt.deletions(this.iso.baseCommit, int.branch);
    const lines = this.merged.map((t) => `${this.typeDef(t.type).icon} ${t.id} ${short(t.title, 50)} · ${this.modelLabel((t.finalSlot || t.slot).modelRef)} · ✓ ${t.verdict.score}`);
    const decision = await requestApproval({
      id: `merge-${this.id}`,
      tool: 'merge_worktree',
      noAlways: true,
      scope: this.sessionId,
      mode: this.mode(),
      signal: this.signal,
      emit: (ev) => this.emit(ev),
      details: {
        target: `${this.merged.length} task${this.merged.length === 1 ? '' : 's'} → ${this.iso.branch}`,
        preview: [...lines, ...(conflicts.length ? conflicts.map((c) => `${c.resolved ? '⛙ resolved' : '✗ left out'}: ${c.taskId} (${c.files.join(', ')})`) : []), '', stat].join('\n').slice(0, 4000),
        risk: dels > 0 || changed.length > 25 || resolved ? 'high' : 'medium',
        note: `RAID ${this.id} · ${changed.length} file${changed.length === 1 ? '' : 's'}`,
      },
    });
    this.checkAbort();
    if (decision === 'deny') {
      this.setMerge({ status: 'denied', ...base });
      mergeMember('failed', 'denied');
      return;
    }
    const res = await this.wt.mergeIntoFolder({ ref: int.branch, message: `Crunch Code: ${(this.rec.plan && this.rec.plan.commitTitle) || short(this.title, 60)} (${this.id})`, branch: this.iso.branch });
    // checked before (merger holds the merge, tasks done), landed in git, now recorded: never refused (merge_ok)
    if (res.status === 'merged' && this.witness) await this.kernelStep(() => this.witness.merged(this.merged.map((t) => t.id)));
    // (n: the files the merge changed, for GameMaster's report: server/gm/party.js partyEnd)
    this.setMerge({ status: res.status, ...base, ...(res.commit ? { commit: res.commit } : {}), ...(res.status === 'merged' ? { n: changed.length } : {}), ...(res.note && res.status !== 'merged' ? { note: res.note } : {}) });
    mergeMember(res.status === 'merged' ? 'done' : 'failed', res.status === 'merged' ? res.commit.slice(0, 7) : res.status);
  }

  // E-7, a SAVE POINT: nothing is merged with git. The files `int` changed are written back into the folder, only those
  // the user did not change while the RAID ran (savepoint.js writeBack); the MERGE TITAN lists which, and which not
  async writeBackInt(int, base, { conflicts, resolved }, mergeMember) {
    const plan = await writeBackPlan(this.sp, int.branch);
    if (!plan.write.length) {
      this.spOut = plan.keep.length ? { status: 'kept', skipped: plan.keep.slice(0, 50) } : { status: 'none' };
      this.setMerge({ status: this.spOut.status, ...base, ...(plan.keep.length ? { skipped: this.spOut.skipped } : {}) });
      mergeMember(plan.keep.length ? 'failed' : 'done', plan.keep.length ? 'kept' : 'nothing to write');
      return;
    }
    this.setMerge({ status: 'pending', ...base });
    const d = titanDetails(this.sp, plan, (key, vars) => msg(this.lang, key, vars), 'RAID');
    const lines = this.merged.map((t) => `${this.typeDef(t.type).icon} ${t.id} ${short(t.title, 50)} · ${this.modelLabel((t.finalSlot || t.slot).modelRef)} · ✓ ${t.verdict.score}`);
    const decision = await requestApproval({
      id: `merge-${this.id}`,
      tool: 'merge_worktree',
      noAlways: true,
      scope: this.sessionId,
      mode: this.mode(),
      signal: this.signal,
      emit: (ev) => this.emit(ev),
      details: {
        target: d.target,
        preview: [...lines, ...(conflicts.length ? conflicts.map((c) => `${c.resolved ? '⛙ resolved' : '✗ left out'}: ${c.taskId} (${c.files.join(', ')})`) : []), '', ...d.lines].join('\n').slice(0, 4000),
        risk: resolved ? 'high' : d.risk,
        note: `RAID ${this.id} · ${d.note}`,
      },
    });
    this.checkAbort();
    if (decision === 'deny') {
      this.spOut = { status: 'denied', skipped: plan.keep.slice(0, 50) };
      this.setMerge({ status: 'denied', ...base });
      mergeMember('failed', 'denied');
      return;
    }
    // the check again, right before the write: the folder may have changed while the MERGE TITAN waited
    const w = await writeBack(this.sp, int.branch);
    this.spOut = w.out;
    this.spWritten = w.written;
    const ok = w.out.status === 'written';
    if (ok && this.witness) await this.kernelStep(() => this.witness.merged(this.merged.map((t) => t.id)));
    this.setMerge({ status: w.out.status, ...base, n: w.out.n, files: w.out.files, deleted: w.out.deleted, skipped: w.out.skipped });
    mergeMember(ok ? 'done' : 'failed', ok ? `written ${w.out.n}` : 'kept');
  }

  // the SAVE POINT at the RAID's end (cleanup, STOP, a failure): its record says what was written back; `int` stays
  // in it whenever it has commits (the RAID's result). The LOG gets its line, with "Undo the write-back"
  async closeSp(out) {
    const sp = this.sp;
    if (!sp) return;
    this.sp = null;
    let shared = null;
    try {
      const int = this.rec.git.branches.find((b) => b.task === 'int');
      if (int && this.wt && (await this.wt.count(sp.base, int.name)) > 0) shared = int.name;
    } catch {
      /* the record says kept */
    }
    let m;
    try {
      m = closeSavePoint(sp, out, { written: out.status === 'written' ? this.spWritten : [], shared });
    } catch {
      return;
    }
    this.rec.merge.savepoint = sp.id;
    this.save();
    this.emit(savepointEnd(m, 'raid'));
  }

  // ── 8. cleanup ──────────────────────────────────────────────────────
  // worktrees go; a branch goes when its work is safe elsewhere (merged into int, or int merged
  // into the folder) or it has no commits; keepBranches decides the rest
  async cleanup() {
    if (this.sp) return this.cleanupSp();
    if (!this.wt) return;
    await this.wt.removeAll();
    const kb = this.config.keepBranches;
    const landed = this.rec.merge.status === 'merged';
    const intoInt = new Set((this.merged || []).map((t) => t.branchFinal));
    const keep = new Set();
    for (const b of this.rec.git.branches) {
      const n = await this.wt.count(b.base, b.name);
      if (!n || kb === 'none') continue;
      if (kb === 'all') {
        keep.add(b.name);
        continue;
      }
      const isInt = b.task === 'int';
      if (isInt ? !landed : !intoInt.has(b.name)) keep.add(b.name);
    }
    await this.wt.deleteBranches(keep);
    this.rec.branchesKept = [...keep];
    this.save();
  }

  // a SAVE POINT's worktrees go. Its branches stay in it while they hold work the folder did not get: int (the RAID's
  // result) and the task branches not merged into int. They are in the data folder, not in a repository of the user,
  // so the report does not list them (branchesKept stays empty)
  async cleanupSp() {
    await this.wt.removeAll();
    const intoInt = new Set((this.merged || []).map((t) => t.branchFinal));
    const keep = new Set();
    for (const b of this.rec.git.branches) if ((b.task === 'int' || !intoInt.has(b.name)) && (await this.wt.count(b.base, b.name)) > 0) keep.add(b.name);
    await this.wt.deleteBranches(keep);
    this.rec.branchesKept = [];
    await this.closeSp(this.spOut || { status: keep.size ? 'kept' : 'none' });
  }

  // STOP or a failure with a SAVE POINT: nothing more is written; what was written stays recorded (undo still works)
  async dropSp() {
    const keep = new Set();
    try {
      await this.wt.removeAll();
      for (const b of this.rec.git.branches) if ((await this.wt.count(b.base, b.name)) > 0) keep.add(b.name);
      await this.wt.deleteBranches(keep);
    } catch {
      /* the worktrees: recover() at the next start */
    }
    this.rec.branchesKept = [];
    await this.closeSp(this.spOut && this.spOut.status === 'written' ? this.spOut : { status: keep.size ? 'kept' : 'none' });
  }

  // STOP: WIP commits were made by each dispatch; remove worktrees, keep branches with commits
  async stopCleanup() {
    this.rec.status = 'aborted';
    this.rec.endedAt = Date.now();
    try {
      if (this.sp) await this.dropSp();
      else if (this.wt) {
        await this.wt.removeAll();
        const keep = new Set();
        for (const b of this.rec.git.branches) if ((await this.wt.count(b.base, b.name)) > 0) keep.add(b.name);
        await this.wt.deleteBranches(keep);
        this.rec.branchesKept = [...keep];
      }
    } finally {
      this.save();
      // the RAID card gets its final state; there is no report and no turn.end after a STOP
      const tasks = this.summaryTasks();
      const merge = this.mergeSummary();
      this.emit({ type: 'orch.end', status: 'aborted', tokens: { ...this.tokens }, summary: { tasks, merge, branchesKept: this.rec.branchesKept.slice(), statsDelta: [] } });
      this.turn.orch = { runId: this.id, status: 'aborted', isolation: this.rec.isolation, tasks, merge, tokens: { ...this.tokens }, branchesKept: this.rec.branchesKept.slice() };
      this.leaveNote(['The user stopped it.', ...tasks.map((t) => `- ${t.id} · ${t.title}: ${t.status}`), ...(this.rec.branchesKept.length ? [`Branches kept: ${this.rec.branchesKept.join(', ')}`] : [])].join('\n'), 'stopped');
    }
  }

  summaryTasks() {
    return this.tasks.map((t) => {
      const ref = (t.finalSlot || t.slot || {}).modelRef || null;
      return { id: t.id, type: t.type, title: t.title, modelRef: ref, modelLabel: ref ? this.modelLabel(ref) : '', status: t.status, verdict: t.verdict ? { success: t.verdict.success, score: t.verdict.score, reason: t.verdict.reason } : null };
    });
  }

  async failRun(err) {
    const message = short((err && err.message) || err, 300);
    this.rec.status = 'failed';
    this.rec.error = message;
    try {
      if (this.sp) await this.dropSp();
      else if (this.wt) {
        await this.wt.removeAll();
        const keep = new Set();
        for (const b of this.rec.git.branches) if ((await this.wt.count(b.base, b.name)) > 0) keep.add(b.name);
        await this.wt.deleteBranches(keep);
        this.rec.branchesKept = [...keep];
      }
    } catch {
      /* cleaned up by recover() at the next start */
    }
    this.rec.endedAt = Date.now();
    this.save();
    const text = msg(this.rlang, 'orch.report.crashed', { message });
    this.emit({ type: 'error', message });
    this.finishTurn(text, 'failed');
  }

  // ── 9. report ───────────────────────────────────────────────────────
  // key: why (the party gate's cancel by default; err.swarm.sp.cancelled: the SAVE POINT check)
  async endCancelled(key = 'orch.report.cancelled') {
    this.rec.status = 'cancelled';
    this.rec.endedAt = Date.now();
    this.save();
    this.finishTurn(msg(this.rlang, key), 'cancelled');
  }

  // a SAVE POINT's line of the report: the same words as a Swarm's (swarm.report.sp*)
  spLine(m, L) {
    const skipped = (m.skipped || []).length;
    const list = (m.skipped || []).slice(0, 8).join(', ');
    const left = m.conflicts && !m.resolved ? ` ${L('orch.report.leftOut', { list: m.conflicts.map((c) => c.taskId).join(', ') })}` : '';
    switch (m.status) {
      case 'written':
        return `${L('swarm.report.spWritten', { n: m.n || 0, days: savepointLimits(this.config.swarm || {}).days })}${skipped ? ` ${L('swarm.report.spSkipped', { n: skipped, list })}` : ''}${left}`;
      case 'kept':
        return skipped ? L('swarm.report.spAllChanged', { n: skipped, list }) : L('swarm.report.spKept');
      case 'denied':
        return L('swarm.report.spDenied');
      case 'conflict':
        return `${L('orch.report.conflict')} ${L('swarm.report.spKept')}`;
      case 'failed':
        return L('swarm.report.spFailed', { note: m.note || m.status });
      default:
        return '';
    }
  }

  mergeLine() {
    const m = this.rec.merge;
    const L = (key, vars) => msg(this.rlang, key, vars);
    if (this.rec.savepoint) return this.spLine(m, L);
    const kept = this.rec.branchesKept.length ? ` ${L('orch.report.kept', { list: this.rec.branchesKept.join(', ') })}` : '';
    switch (m.status) {
      case 'merged':
        return `${L('orch.report.merged', { n: m.tasks.length, branch: this.iso.branch, commit: String(m.commit || '').slice(0, 7) })}${m.conflicts && !m.resolved ? ` ${L('orch.report.leftOut', { list: m.conflicts.map((c) => c.taskId).join(', ') })}` : ''}${kept}`;
      case 'denied':
        return `${L('orch.report.denied')}${kept}`;
      case 'blocked-dirty':
        return `${L('orch.report.dirty', { list: (m.files || []).join(', ') })}${kept}`;
      case 'conflict':
        return `${L('orch.report.conflict')}${kept}`;
      case 'failed':
        return `${L('orch.report.mergeFailed', { note: m.note || m.status })}${kept}`;
      default:
        return kept.trim();
    }
  }

  fallbackReport() {
    const ok = this.tasks.filter((t) => t.verdict && t.verdict.success).length;
    const head = msg(this.rlang, 'orch.report.head', { ok, n: this.tasks.length });
    return [head, '', ...this.tasks.map((t) => `- ${t.verdict && t.verdict.success ? '✓' : '✗'} ${t.id} · ${t.title}${t.verdict && t.verdict.reason ? ` — ${t.verdict.reason}` : ` (${t.status})`}`)].join('\n');
  }

  endReport() {
    const ok = this.tasks.filter((t) => t.verdict && t.verdict.success).length;
    const status = ok === 0 ? 'failed' : ok === this.tasks.length ? 'done' : 'partial';
    const text = [this.reviewReport || this.fallbackReport(), '', this.mergeLine()].join('\n').trim();
    this.rec.status = status === 'failed' ? 'failed' : 'done';
    this.rec.result = status;
    this.rec.endedAt = Date.now();
    this.rec.report = text;
    this.save();
    this.emit({ type: 'workflow.end', id: this.id, status: status === 'failed' ? 'failed' : 'done' });
    if (status === 'failed') this.emit({ type: 'error', message: msg(this.rlang, 'orch.report.allFailed') });
    this.finishTurn(text, status);
  }

  // the RAID's result for the session's own agent: a harness keeps its own conversation, which never saw the RAID.
  // Heard once, at the head of its next turn (sessions.js harnessNotice, takeNote when it plans the next RAID)
  leaveNote(text, status) {
    if (!this.model || this.model.provider !== 'harness') return; // our own loop has the report in its messages
    const lines = [
      `While you were away from this conversation, a party of other agents ran a RAID for the user's request: "${short(this.objective, 300)}" (run ${this.id}: ${status}).`,
      ...(this.brief ? [`The brief you wrote for them: ${short(this.brief, 600)}`] : []),
      'Its result, as the user saw it:',
      String(text || '').slice(0, 3000),
    ];
    this.s.raidNote = { at: Date.now(), runId: this.id, text: lines.join('\n') };
  }

  // the merge as orch.end and the turn record say it (a SAVE POINT: its id and how many files went back)
  mergeSummary() {
    const m = this.rec.merge;
    return { status: m.status, commit: m.commit || null, ...(m.savepoint ? { savepoint: m.savepoint, n: m.n || 0 } : m.n != null ? { n: m.n } : {}) };
  }

  finishTurn(text, status) {
    this.leaveNote(text, status);
    const tasks = this.summaryTasks();
    const merge = this.mergeSummary();
    this.emit({ type: 'text.delta', text });
    this.emit({ type: 'orch.end', status, tokens: { ...this.tokens }, summary: { tasks, merge, branchesKept: this.rec.branchesKept.slice(), statsDelta: this.rec.statsDelta.slice() } });
    this.turn.orch = { runId: this.id, status, isolation: this.rec.isolation, tasks, merge, tokens: { ...this.tokens }, branchesKept: this.rec.branchesKept.slice() };
    this.emit({ type: 'turn.end', messages: [{ role: 'assistant', content: text }] });
  }
}
