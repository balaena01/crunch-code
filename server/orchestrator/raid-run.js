// A RAID's run (Issue #8: moved from raid.js as it was): the DAG of tasks, each task's attempts and dispatches, the
// workspaces of the workers, and the kernel that watches every move. raid.js adds these methods to Raid with
// mixin(Raid, …, RaidRun, …): `this` is the Raid.
import fs from 'node:fs';
import path from 'node:path';
import { saveWorker, RUNS_DIR } from './runlog.js';
import { nextCandidate, providerOf } from './policy.js';
import { runDag } from './scheduler.js';
import { newDispatch, workerPrompt, runDispatch, endDispatchStreams, summaryOf } from './worker.js';
import { msg } from '../i18n.js';
import { httpError } from '../sessions.js';
import { scratchDirOf } from '../tools.js';
import { INTEGRATE } from './catalog.js';
import { Witness } from '../kernel/witness.js';
import { formatKernelLog } from '../kernel/gate.js';
import { recordKernelRun } from '../kernel/stats.js';
import { short, TERMINAL } from './util.js';

export class RaidRun {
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
}
