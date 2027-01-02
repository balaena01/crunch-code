// swarm_cancel (server/swarm/run.js): the leader cancels a task that is no longer needed (duplicate, replaced,
// obsolete), with a reason kept on the board, in the LOG and in the run's record. Refused if the task is already
// done or cancelled, or if another active (not done / not cancelled) task has a hard or artifact dependency on it.
// If an agent holds the task, concrete uncommitted files covered by its paths (including paths acquired before
// swarm_await, excluding files protected by other active or committing tasks) are undone under the agent's worktree
// lock, and the holder is notified.
import { cleanText } from '../diagnostics.js';
import { scrubToken } from './mcp.js';
import { coveredNorm } from './run.js';

const short = (s, n) => {
  const a = Array.from(String(s == null ? '' : s).replace(/\s+/g, ' ').trim());
  return a.length > n ? `${a.slice(0, n - 1).join('')}…` : a.join('');
};

// sw: the Swarm; agent: who calls; { task, reason } → the tool's result
export async function cancelTask(sw, agent, { task, reason = '' }) {
  const lead = sw.leader;
  if (agent.id !== lead) {
    return {
      ok: false,
      summary: 'leader only',
      output: `Only the leader (${lead}) can cancel a task. Ask ${lead} with swarm_say (to: "${lead}") and say why task ${task} should be cancelled. Nothing was done.`,
    };
  }
  const why = short(cleanText(scrubToken(agent, String(reason || '')), { secrets: [agent.model?.apiKey] }), 300);
  if (!why) {
    return {
      ok: false,
      summary: 'no reason',
      output: `To cancel task ${task}, say why in reason (it stays on the board and in the LOG). Nothing was done.`,
    };
  }
  const tasks = await sw.boardTasks();
  const target = tasks.find((t) => t.id === task);
  if (!target) {
    return { ok: false, summary: 'no such task', output: `There is no task ${task} on the board. Nothing was done.` };
  }
  if (target.status === 'done') {
    return {
      ok: false,
      summary: 'already done',
      output: `Task ${task} is already done (its work is merged into the shared branch) and cannot be cancelled. Nothing was done.`,
    };
  }
  if (target.status === 'cancelled') {
    return {
      ok: false,
      summary: 'already cancelled',
      output: `Task ${task} is already cancelled. Nothing was done.`,
    };
  }
  const blockedBy = tasks.filter(
    (u) => u.id !== task && u.status !== 'cancelled' && u.status !== 'done'
      && (u.deps || []).some((d) => d.on === task && (d.kind === 'hard' || d.kind === 'art' || d.kind === 'artifact')),
  );
  if (blockedBy.length) {
    const list = blockedBy.map((u) => {
      const um = sw.tasks.get(u.id);
      return `t${u.id}${um?.title ? ` "${um.title}"` : ''} (${u.status})`;
    }).join(', ');
    return {
      ok: false,
      summary: 'has dependents',
      output: `Cannot cancel task ${task}: other active tasks depend on it (${list}). Cancel or resolve those dependent tasks first. Nothing was done.`,
    };
  }
  const h = sw.held.get(task);
  const ownerId = (h && h.agent) || target.owner || null;
  const holder = ownerId ? sw.agent(ownerId) : null;
  const actor = holder || (ownerId ? { id: ownerId } : agent);
  const kernelActorId = ownerId || agent.id;
  const other = !!(ownerId && ownerId !== agent.id);
  let undoError = null;

  const commitCancel = async () => {
    const r = await sw.move(actor, ['cancel', kernelActorId, task], task);
    if (r.error) return { refused: sw.refusedText(r.error, agent, task) };
    sw.held.delete(task);
    if (h) sw.waiting.delete(`${task}:${h.epoch}`);
    else if (target.epoch != null) sw.waiting.delete(`${task}:${target.epoch}`);
    const meta = sw.tasks.get(task);
    const candidatePaths = [...new Set([...(meta?.paths || []), ...(meta?.dirtyPaths || [])])];
    if (ownerId && candidatePaths.length) {
      let lostList = [];
      try {
        const { undoFiles, lostPaths } = await sw.resolveUndoPaths(ownerId, candidatePaths, { excludeTask: task, strict: true });
        lostList = lostPaths;
        if (other && holder) {
          for (const p of lostList) holder.lostPaths.add(p);
        }
        if (undoFiles.length && sw.place && typeof sw.place.undo === 'function') {
          await sw.place.undo(ownerId, undoFiles);
        }
      } catch (err) {
        if (other && holder && !lostList.length) {
          const prot = sw.otherTaskProtectedPaths(ownerId, task);
          for (const p of candidatePaths) {
            if (!coveredNorm(p, prot) && !prot.some((pr) => coveredNorm(pr, [p]))) holder.lostPaths.add(p);
          }
        }
        undoError = short((err && err.message) || err, 200);
        sw.errors.push({ agent: ownerId, message: `undo t${task} failed: ${undoError}` });
      }
    }
    if (meta) {
      if (meta.paths) meta.paths.clear();
      if (meta.dirtyPaths) meta.dirtyPaths.clear();
      meta.cancelled = { by: agent.id, reason: why, at: Date.now() };
      meta.final = true;
      meta.failed = false;
    }
    sw.offered.delete(task);
    for (const a of sw.agents.values()) {
      if (a.offer === task) a.offer = null;
    }
    sw.checkpoint();
    return { meta };
  };

  const done = await (ownerId ? sw.withAgentWorktree(ownerId, commitCancel) : commitCancel());
  if (done.refused) return done.refused;
  const { meta } = done;
  if (ownerId) {
    sw.emit({ type: 'swarm.lock', agent: ownerId, task, key: '', on: false });
  }
  sw.emit({ type: 'swarm.status', task, status: 'cancelled', agent: agent.id, reason: why, ...(other ? { from: ownerId } : {}), ...(undoError ? { undoFailed: true } : {}) });
  sw.activity();
  if (other && holder) {
    const undoNote = undoError
      ? ` Automatic undo of your uncommitted changes failed (${undoError}); clean up any leftover files before working on other tasks.`
      : ' Your changes for it were undone; do not work on it any more.';
    holder.addNote(
      'lost',
      `The leader ${agent.id} cancelled task ${task}${meta && meta.title ? ` "${meta.title}"` : ''}: ${why}.${undoNote}`,
      { task },
    );
  }
  const output = undoError
    ? (other
      ? `Task ${task} is cancelled; undoing ${ownerId}'s uncommitted files failed (${undoError}), and ${ownerId} was told why.`
      : `Task ${task} is cancelled; undoing your uncommitted files failed (${undoError}).`)
    : (other
      ? `Task ${task} is cancelled; ${ownerId}'s changes for it were undone, and ${ownerId} was told why.`
      : ownerId
        ? `Task ${task} is cancelled; your changes for it were undone.`
        : `Task ${task} is cancelled.`);
  return { ok: true, summary: `cancelled t${task}`, output };
}
