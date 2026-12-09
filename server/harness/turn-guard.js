// The outcome guard (server/outcome.js) in a harness that runs its commands itself and cannot hold a result back while
// a warning waits: Codex (O4) and the ACP CLIs (O5: Grok Build, Gemini CLI, the trial ACP agents).
// docs/internal/outcome-guard.md 3.3 and 4.2.
//   before  a command's files before it runs: right after its approval (Codex item/commandExecution/requestApproval,
//           ACP session/request_permission), or, for an ACP call that runs without asking, when it is seen running
//   after   its result came (Codex item/completed, ACP tool_call_update completed / failed): the files it changed →
//           files.changed (outcome.js). The look runs beside the turn; the turn ends only when every look is done
//   a protected file changed: the turn is stopped at once (stop(): Codex turn/interrupt, ACP session/cancel), a LOG
//           line says so (srv.notice.guardStop), and the warning waits (or READ and a key file put it back without
//           asking). What was decided reaches the AI at its next turn (outcome.later → sessions.js harnessNotice)
// A crunch-sh MCP command is not looked at here: POST /api/sh/mcp runs it with the same guard and waits for the warning
// itself (server/sh/mcp.js). Edits (apply_patch, an ACP edit) open no window: sessions.js notes their files (noteWrite),
// so a change they make inside a command's window is not counted as the command's.
//
// turnGuard({ outcome, signal, emit, label, stop }) → null without a guard (GameMaster, a RAID worker, a Swarm agent,
// the mock, a backstage call), else
//   { hit, has(id), before(id, { tool, details }), drop(id), start(id, details | Promise), after(id), settle() }
export function turnGuard({ outcome, signal = null, emit, label, stop }) {
  if (!outcome) return null;
  const opened = new Set(); // ids whose window this turn opened
  const opening = new Map(); // id → its before() on its way (start: an ACP call seen running without asking)
  const started = new Set(); // ids start() took (once each, window or not)
  const looks = new Set(); // the looks after a command, still running
  let hit = null; // { files }: a protected file changed, the turn was stopped
  const onHit = ({ files }) => {
    const list = Array.isArray(files) ? files : [];
    if (hit) {
      hit.files = [...new Set([...hit.files, ...list])];
      return;
    }
    hit = { files: [...list] };
    if (signal && signal.aborted) return; // (the user's STOP stopped the turn already: no second stop, no line)
    const names = list.join(', ');
    emit({ type: 'notice', level: 'warn', key: 'srv.notice.guardStop', vars: { label, files: names }, message: `A command of ${label} changed protected files (${names}), so this turn was stopped. Whether they were put back or kept is told to ${label} with your next message.` });
    try {
      stop();
    } catch {
      /* the turn ends by itself */
    }
  };
  const open = async (id, { tool = 'run_command', details = {} } = {}) => {
    try {
      if (await outcome.before(id, { tool, details })) opened.add(id);
    } catch {
      /* no window */
    }
  };
  const g = {
    get hit() {
      return hit;
    },
    has: (id) => opened.has(id) || opening.has(id),
    // before a command runs (the caller waits for it: the approval is answered after it). A window start() is still
    // opening is waited for first, so this one is the last look before the command runs
    async before(id, opts = {}) {
      if (!id) return;
      const o = opening.get(id);
      if (o) await o;
      await open(id, opts);
    },
    // a window that will not run after all (its permission request was refused): closed without a look
    drop(id) {
      const o = opening.get(id);
      const close = () => {
        opened.delete(id);
        outcome.drop(id);
      };
      if (o) o.then(close);
      else close();
    },
    // a command seen running without an approval (an ACP agent that does not ask): its window opens now, once per id.
    // details: what the command is (describePermission), or a promise of it
    start(id, details) {
      if (!id || started.has(id) || g.has(id) || outcome.has(id)) return;
      started.add(id);
      const p = Promise.resolve(details)
        .then((d) => open(id, { details: d || {} }))
        .catch(() => {})
        .finally(() => opening.delete(id));
      opening.set(id, p);
    },
    // its result came: what it changed, beside the turn
    after(id) {
      if (!id) return;
      const p = (async () => {
        const o = opening.get(id);
        if (o) await o;
        if (!outcome.has(id)) return;
        opened.delete(id);
        let words = '';
        try {
          words = await outcome.after(id, { signal, onHit });
        } catch {
          words = '';
        }
        if (words) outcome.later(words.trim());
      })();
      looks.add(p);
      p.finally(() => looks.delete(p));
    },
    // the turn ends: a window still open (a command whose result never came: a stop) is looked at too, then every look
    // is waited for (a warning still waiting keeps the turn open until it is answered, or the turn is stopped)
    async settle() {
      for (const id of [...opened, ...opening.keys()]) g.after(id);
      while (looks.size) await Promise.allSettled([...looks]);
    },
  };
  return g;
}
