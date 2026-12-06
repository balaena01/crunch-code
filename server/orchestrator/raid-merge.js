// A RAID's review and merge (Issue #8: moved from raid.js as they were): the reviewer's verdicts and the ability stats,
// the merge of the winners into `int` and then into the folder, and a SAVE POINT's write-back. raid.js adds these
// methods to Raid with mixin(Raid, …, RaidMerge, …): `this` is the Raid. raid.js and index.js re-export REVIEW_SCHEMA.
import path from 'node:path';
import { dirtyFiles } from './worktree.js';
import { requestApproval } from '../approvals.js';
import { msg } from '../i18n.js';
import { normPath } from '../kernel/index.js';
import { writeBackPlan, writeBack, titanDetails, closeSavePoint, savepointEnd } from '../swarm/savepoint.js';
import { short } from './util.js';

export const REVIEW_SCHEMA = {
  type: 'object',
  required: ['verdicts'],
  properties: {
    report: { type: 'string' },
    verdicts: { type: 'array', items: { type: 'object', required: ['taskId', 'success'], properties: { taskId: { type: 'string' }, success: { type: 'boolean' }, score: { type: 'number' }, reason: { type: 'string' }, merge: { type: 'boolean' } } } },
  },
};
const REVIEW_SYSTEM = 'You are the reviewer of a Crunch Code RAID. Judge each task against its spec, then write the report for the user. Answer with one JSON object only.';

export class RaidMerge {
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
}
