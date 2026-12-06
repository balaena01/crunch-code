// A RAID's end (Issue #8: moved from raid.js as it was): the worktrees and branches cleaned up (after the run, a STOP or
// a failure) and the report as text, orch.end and turn.end. raid.js adds these methods to Raid with
// mixin(Raid, …, RaidEnd): `this` is the Raid.
import { msg } from '../i18n.js';
import { savepointLimits } from '../swarm/savepoint.js';
import { short } from './util.js';

export class RaidEnd {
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
