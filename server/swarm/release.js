// swarm_release (server/swarm/run.js): giving a task back to the board undoes what was written for it. A task with
// written work goes back only by the leader, with a reason (kept on the board, in the LOG and the run's record); the
// leader may give back another agent's task that way too (the kernel's move is the holder's, as for an agent that
// rests). Other agents are told to ask the leader. A task with nothing written goes back by its holder as before.
import { cleanText } from '../diagnostics.js';
import { scrubToken } from './mcp.js';
import { coveredNorm } from './run.js';

const short = (s, n) => {
  const a = Array.from(String(s == null ? '' : s).replace(/\s+/g, ' ').trim());
  return a.length > n ? `${a.slice(0, n - 1).join('')}…` : a.join('');
};

// sw: the Swarm; agent: who calls; { task, reason } → the tool's result
export async function releaseTask(sw, agent, { task, reason = '' }) {
  const h = sw.held.get(task);
  const meta = sw.tasks.get(task);
  const why = short(cleanText(scrubToken(agent, String(reason || '')), { secrets: [agent.model?.apiKey] }), 300);
  const lead = sw.leader;
  if (h && h.agent !== agent.id) {
    if (agent.id !== lead) return { ok: false, summary: 'not yours', output: `You do not hold task ${task}; ${h.agent} does. Only its holder gives it back. To have another agent's written work undone, ask the leader (${lead}) with swarm_say (to: "${lead}") and say why.` };
    if (!why) return { ok: false, summary: 'no reason', output: `Task ${task} is ${h.agent}'s. To give it back, say why in reason (it stays on the board and in the LOG). Nothing was done.` };
    return giveBack(sw, agent, sw.agent(h.agent), task, h, why);
  }
  const written = h ? await writtenFor(sw, agent.id, meta) : [];
  if (written.length && agent.id !== lead) {
    return { ok: false, summary: 'has work', output: `Task ${task} has work you wrote (${written.slice(0, 8).join(', ')}). Only the leader (${lead}) gives back a task with written work, with a reason: ask ${lead} with swarm_say (to: "${lead}") and say why. To keep the work, finish the task with swarm_finish. Nothing was done.` };
  }
  if (written.length && !why) return { ok: false, summary: 'no reason', output: `Task ${task} has work you wrote (${written.slice(0, 8).join(', ')}). To give it back, say why in reason (it stays on the board and in the LOG). Nothing was done.` };
  return giveBack(sw, agent, agent, task, h, written.length ? why : '');
}

// the paths of a task (relative to the folder) its holder changed in its worktree: the work a release undoes
async function writtenFor(sw, holderId, meta) {
  const paths = meta ? [...new Set([...(meta.paths || []), ...(meta.dirtyPaths || [])])] : [];
  if (!paths.length) return [];
  const dirty = await sw.place.changed(holderId).catch(() => []);
  return paths.filter((rel) => {
    const g = sw.place.gitPath(rel);
    return dirty.some((d) => coveredNorm(d, [g]));
  });
}

// the release itself: by the holder, or by the leader for another agent's task. The holder's changes for it are
// undone; a later write of theirs there is put back if they ever hold it again; they hear why. why: '' when nothing
// was written
async function giveBack(sw, by, holder, task, h, why) {
  const other = holder.id !== by.id;
  let undoError = null;
  const done = await sw.withAgentWorktree(holder.id, async () => {
    const r = await sw.move(holder, ['release', holder.id, task, other ? h.epoch : sw.epochOf(by, task)], task);
    if (r.error) return { refused: sw.refusedText(r.error, by, task) };
    sw.held.delete(task);
    const meta = sw.tasks.get(task);
    const candidatePaths = [...new Set([...(meta?.paths || []), ...(meta?.dirtyPaths || [])])];
    if (candidatePaths.length) {
      let lostList = [];
      try {
        const { undoFiles, lostPaths } = await sw.resolveUndoPaths(holder.id, candidatePaths, { excludeTask: task, strict: true });
        lostList = lostPaths;
        if (other) for (const p of lostList) holder.lostPaths.add(p);
        if (undoFiles.length && sw.place && typeof sw.place.undo === 'function') {
          await sw.place.undo(holder.id, undoFiles);
        }
      } catch (err) {
        if (other && !lostList.length) {
          const prot = sw.otherTaskProtectedPaths(holder.id, task);
          for (const p of candidatePaths) {
            if (!coveredNorm(p, prot) && !prot.some((pr) => coveredNorm(pr, [p]))) holder.lostPaths.add(p);
          }
        }
        undoError = short((err && err.message) || err, 200);
        sw.errors.push({ agent: holder.id, message: `undo t${task} failed: ${undoError}` });
      }
    }
    if (meta) {
      if (meta.paths) meta.paths.clear();
      if (meta.dirtyPaths) meta.dirtyPaths.clear();
    }
    if (meta && why) meta.released = { by: by.id, from: holder.id, reason: why, at: Date.now() };
    return { meta };
  });
  if (done.refused) return done.refused;
  const { meta } = done;
  sw.emit({ type: 'swarm.status', task, status: 'todo', agent: holder.id, why: 'released', ...(other ? { by: by.id } : {}), ...(why ? { reason: why } : {}) });
  sw.emit({ type: 'swarm.lock', agent: holder.id, task, key: '', on: false });
  if (other) {
    const undoNote = undoError
      ? ` Automatic undo of your uncommitted changes failed (${undoError}); clean up any leftover files before working on other tasks.`
      : ' Your changes for it were undone; do not work on it any more.';
    holder.addNote('lost', `The leader ${by.id} gave task ${task}${meta && meta.title ? ` "${meta.title}"` : ''} back to the board: ${why}.${undoNote}`, { task });
  }
  const output = undoError
    ? (other
      ? `Task ${task} is back on the board; undoing ${holder.id}'s uncommitted files failed (${undoError}), and ${holder.id} was told why.`
      : `Task ${task} is back on the board; undoing your uncommitted files failed (${undoError}).`)
    : (other
      ? `Task ${task} is back on the board; ${holder.id}'s changes for it were undone, and ${holder.id} was told why.`
      : `Task ${task} is back on the board; your changes for it were undone.`);
  return { ok: true, summary: `released t${task}`, output };
}
