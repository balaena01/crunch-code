// A RAID's plan and its desk (Issue #8: moved from raid.js as they were): the session's own agent plans the RAID, the
// desk tells it how the run is going, and ask() runs a planner / reviewer call. raid.js adds these methods to Raid with
// mixin(Raid, RaidPlan, …): `this` is the Raid.
import path from 'node:path';
import { saveWorker, RUNS_DIR } from './runlog.js';
import { PLAN_SCHEMA, SPECIFY_SCHEMA, PLANNER_SYSTEM, BRIEF_MAX, plannerPrompt, specifyPrompt, normalizePlan, fallbackPlan, expandWorkflow, addFileDeps, commitTitle } from './planner.js';
import { askJson } from './structured.js';
import { endDispatchStreams } from './worker.js';
import { requestApproval, checkProhibited } from '../approvals.js';
import { writeSSE } from '../sessions.js';
import { replyRules } from '../prompt.js';
import { noteHarnessSession } from '../media.js';
import { short, clone, Abort, textHistory, lastLines, lastAnswer } from './util.js';

export class RaidPlan {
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
}
