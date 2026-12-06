// A RAID's PARTY SELECT and party (Issue #8: moved from raid.js as they were): the slots the policy suggests, the party
// gate and the player's answer to it, the player's own tasks. raid.js adds these methods to Raid with
// mixin(Raid, …, RaidParty, …): `this` is the Raid.
import { expandWorkflow, hasCycle, addLevels, addFileDeps } from './planner.js';
import { assign, raidBench } from './policy.js';
import { limitHolds } from '../usage.js';
import { msg } from '../i18n.js';
import { httpError } from '../sessions.js';
import { short, clone } from './util.js';

export class RaidParty {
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
}
