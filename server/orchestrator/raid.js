// One RAID, from the plan to the report (Issue #8: moved from index.js as it was). The Orchestrator (index.js) makes
// one Raid per orchestrated turn; the steps are listed at the top of index.js. This file keeps the constructor, the
// small helpers, the start and the SAVE POINT; the other steps are in files of their own (mixin at the end).
import { newRunId, saveRun } from './runlog.js';
import { nearLimit, limitHolds } from '../usage.js';
import { detect, Worktrees } from './worktree.js';
import { contentText } from '../tokens.js';
import { msg } from '../i18n.js';
import { folderRefusal, savepointLimits, prepareSavePoint, recordSavePoint, dropSavePoint, pruneSavePoints, isLive, LINK_DIRS } from '../swarm/savepoint.js';
import { short, Abort } from './util.js';
// the steps in files of their own (Issue #8): their methods are added to Raid at the end of this file (mixin)
import { mixin } from '../mixin.js';
import { RaidPlan } from './raid-plan.js';
import { RaidParty } from './raid-party.js';
import { RaidRun } from './raid-run.js';
import { RaidMerge } from './raid-merge.js';
import { RaidEnd } from './raid-end.js';
// REVIEW_SCHEMA moved with the review (raid-merge.js); exported from here as before (index.js re-exports it)
export { REVIEW_SCHEMA } from './raid-merge.js';

// ── a RAID ─────────────────────────────────────────────────────────────
export class Raid {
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
}
mixin(Raid, RaidPlan, RaidParty, RaidRun, RaidMerge, RaidEnd);
