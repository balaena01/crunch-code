// The DAG scheduler: start every task whose dependencies are done, as long as
//   - fewer than maxParallel tasks run
//   - its provider has a free slot (providerLimits, e.g. claude-code: 2)
//   - in serial mode (no worktrees), no other writing task runs: one folder, one writer
// A task whose dependency failed, was blocked or was cancelled becomes blocked itself.
// runTask(task) does the attempts (and retries) and resolves with the task's final status.

const DONE = new Set(['completed', 'failed', 'blocked', 'cancelled']);

export async function runDag({ tasks, maxParallel = 3, serial = false, signal, providerOf, limitOf, runTask, onStatus = () => {} }) {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const running = new Map(); // taskId → promise
  const perProvider = new Map();
  const setStatus = (t, status, note) => {
    t.status = status;
    onStatus(t, note);
  };
  const order = tasks.slice().sort((a, b) => a.level - b.level || Number(a.id.slice(1)) - Number(b.id.slice(1)));

  for (;;) {
    if (signal && signal.aborted) break;
    // a dead dependency blocks everything after it
    let changed = true;
    while (changed) {
      changed = false;
      for (const t of order) {
        if (t.status !== 'pending' && t.status !== 'ready') continue;
        const dead = t.dependsOn.map((d) => byId.get(d)).find((d) => d && ['failed', 'blocked', 'cancelled'].includes(d.status));
        if (dead) {
          setStatus(t, 'blocked', dead.id);
          changed = true;
        }
      }
    }
    for (const t of order) {
      if (t.status !== 'pending') continue;
      if (t.dependsOn.every((d) => !byId.get(d) || byId.get(d).status === 'completed')) setStatus(t, 'ready');
    }
    for (const t of order) {
      if (t.status !== 'ready' || running.size >= maxParallel) continue;
      if (serial && t.writes && [...running.keys()].some((id) => byId.get(id).writes)) continue;
      const prov = providerOf(t);
      const used = perProvider.get(prov) || 0;
      if (used >= limitOf(prov)) continue;
      perProvider.set(prov, used + 1);
      setStatus(t, 'dispatched');
      const p = Promise.resolve()
        .then(() => runTask(t))
        .catch(() => 'failed')
        .then((status) => {
          perProvider.set(prov, (perProvider.get(prov) || 1) - 1);
          running.delete(t.id);
          if (!DONE.has(t.status)) setStatus(t, status === 'completed' ? 'completed' : status === 'cancelled' ? 'cancelled' : 'failed');
        });
      running.set(t.id, p);
    }
    if (!running.size) break;
    await Promise.race(running.values());
  }
  await Promise.allSettled([...running.values()]);
  // whatever never started (STOP) stays as it is; tasks still waiting are cancelled
  if (signal && signal.aborted) for (const t of order) if (t.status === 'pending' || t.status === 'ready') setStatus(t, 'cancelled');
}
