// A PARTY turn as GameMaster reads it (docs/internal/swarm-gm.md 2-4, 2-6 T6/T7, 2-9): a RAID (server/orchestrator)
// or a Swarm (server/swarm). One place counts its progress, so its tool party_read and the "running" line of its
// TODO (the session's meta.party, web/js/gm-todo.js) never differ.
//   trackParty(run, ev, ctx)     sessions.js onEvent, for every event of a turn: a Swarm's board kept from its events
//                                (its tasks live in the kernel, read only asynchronously), and the problems that wake
//                                GameMaster → [{ pk, detail }] (each told once a turn)
//   limitTimer(run, fire)        a Swarm with a time limit: fire(notice) at 80 % of it, if the turn still runs
//   partyProgress(store, s, run) the counts of the running PARTY (meta.party, party_read), or null
//   partyRead(store, s, run)     party_read: the progress and the tasks (a RAID: status, worker, files; a Swarm: owner,
//                                each AI's state and usage)
//   partyEnd(rec)                a finished PARTY turn in a few numbers (the notice of its end, session_read)
// The words for the model are English; the page words the numbers in its own language.

const TERMINAL = new Set(['completed', 'failed', 'blocked', 'cancelled']);
const MERGE_BAD = new Set(['failed', 'conflict', 'blocked-dirty', 'blocked-kernel']);
const short = (v, n) => {
  const s = String(v == null ? '' : v);
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
};
const modelText = (m) => (typeof m === 'string' ? m : (m && (m.label || m.ref)) || '');

// the time limit a Swarm started with (GUILD → SETTINGS; tests: the same hook as server/swarm/run.js startTimers)
function limitOf(ev) {
  let ms = (Number(ev.timeLimitMin) || 0) * 60000;
  if (process.env.CRUNCH_TEST_HOOKS === '1' && Number(process.env.CRUNCH_TEST_SWARM_LIMIT_MS) > 0 && /\[limit\]/.test(String(ev.goal || ''))) ms = Number(process.env.CRUNCH_TEST_SWARM_LIMIT_MS);
  return ms;
}

// ctx.raidTask(id): a RAID task's { title } (the running RAID's own list), for the notice's words
export function trackParty(run, ev, ctx = {}) {
  if (!run || !ev || typeof ev.type !== 'string') return [];
  const out = [];
  const told = (run.partyTold ||= new Set());
  // detail: short data the notice words in its language (server/gm/prompts.js noticeText, web/js/gm.js noticeLine)
  const tell = (key, pk, detail, party) => {
    if (told.has(key)) return;
    told.add(key);
    out.push({ pk, party, detail: short(detail, 160) });
  };
  // ── a RAID ──
  if (ev.type === 'orch.task' && ev.status === 'failed') {
    const t = ctx.raidTask ? ctx.raidTask(ev.taskId) : null;
    tell(`fail:${ev.taskId}`, 'taskFailed', `${ev.taskId}${t && t.title ? ` "${short(t.title, 60)}"` : ''}${ev.note ? ` (${short(ev.note, 80)})` : ''}`, 'raid');
  } else if (ev.type === 'orch.merge' && MERGE_BAD.has(ev.status)) {
    tell(`merge:${ev.status}`, 'mergeFailed', `${ev.status}${ev.note ? ` (${short(ev.note, 80)})` : ''}`, 'raid');
  }
  if (!ev.type.startsWith('swarm.')) return out;
  // ── a Swarm: its board, from its events ──
  if (ev.type === 'swarm.start') {
    run.party = { kind: 'swarm', id: ev.id || '', goal: short(ev.goal, 300), startedAt: (ev.t || Date.now()) - (ev.usedMs || 0), limitMs: limitOf(ev), tasks: new Map(), agents: new Map((ev.agents || []).map((a) => [a.id, { id: a.id, model: modelText(a.model), state: 'new', pct: null, near: false }])), mergedFiles: 0, over: false };
    run.party.limits = ev.limits || null;
    run.party.turns = ev.turns || 0;
    run.party.criteria = [];
    return out;
  }
  const p = run.party;
  if (!p || p.kind !== 'swarm') return out;
  const agent = (id) => {
    if (!p.agents.has(id)) p.agents.set(id, { id, model: '', state: 'new', pct: null, near: false });
    return p.agents.get(id);
  };
  switch (ev.type) {
    case 'swarm.criteria':
      p.criteria = ev.criteria;
      if (ev.check) p.check = { command: ev.check, state: 'not run yet' };
      break;
    // the check command on the shared result (server/swarm/check.js): its last state
    case 'swarm.check':
      p.check = { command: ev.command || (p.check && p.check.command) || '', state: ev.state, ...(ev.code != null ? { exitCode: ev.code } : {}), ...(ev.tail ? { tail: short(ev.tail, 200) } : {}) };
      break;
    case 'swarm.post':
      p.tasks.set(String(ev.task), { id: String(ev.task), title: short(ev.title, 120), status: 'todo', owner: null, by: ev.agent || null });
      break;
    case 'swarm.status': {
      const id = String(ev.task);
      const t = p.tasks.get(id) || { id, title: '', status: 'todo', owner: null };
      p.tasks.set(id, t);
      t.status = ev.status;
      if (['claimed', 'running', 'blocked'].includes(ev.status)) t.owner = ev.agent || t.owner;
      else if (ev.status === 'todo') t.owner = null;
      else if (ev.status === 'done') t.doneBy = ev.agent || t.owner;
      if (ev.status === 'failed') tell(`fail:${id}`, 'taskFailed', `${id}${t.title ? ` "${short(t.title, 60)}"` : ''}${ev.agent ? ` (${ev.agent})` : ''}`, 'swarm');
      break;
    }
    case 'swarm.agent': {
      const a = agent(ev.agent);
      a.state = ev.state;
      if (ev.state === 'working') p.turns = ev.turns ?? p.turns + 1;
      if (ev.state === 'stalled') {
        const m = modelText(a.model);
        tell(`stalled:${ev.agent}`, 'stalled', `${ev.agent}${m ? ` (${m})` : ''}`, 'swarm');
      }
      const all = [...p.agents.values()];
      // (no AI can work: each rests with its plan used up, or failed). detail: "resting or failed / all"
      if (all.length && all.every((x) => x.state === 'held' || x.state === 'error')) tell('allResting', 'allResting', `${all.length}/${all.length}`, 'swarm');
      break;
    }
    case 'swarm.verifying':
      p.turns = ev.turns;
      break;
    case 'swarm.usage': {
      const a = agent(ev.agent);
      if (ev.pct != null) a.pct = Math.round(Number(ev.pct));
      a.near = ev.level === 'near' || ev.level === 'held';
      break;
    }
    case 'swarm.merge':
      p.mergedFiles += Number(ev.files) || 0;
      break;
    case 'swarm.mergefail':
      tell(`mergefail:${ev.task}`, 'mergeFailed', `${ev.task}${ev.agent ? ` (${ev.agent})` : ''}${ev.why ? `: ${short(ev.why, 80)}` : ''}`, 'swarm');
      break;
    case 'swarm.end':
      p.over = true;
      p.status = ev.status || '';
      break;
    default:
      break;
  }
  return out;
}

// a Swarm with a time limit: at 80 % of it, fire({ pk: 'limitNear', detail: minutes left }) once, while it runs
export function limitTimer(run, fire) {
  const p = run && run.party;
  if (!p || p.kind !== 'swarm' || !(p.limitMs > 0)) return null;
  const t = setTimeout(() => {
    if (p.over) return;
    const left = Math.max(0, p.startedAt + p.limitMs - Date.now());
    fire({ pk: 'limitNear', party: 'swarm', detail: String(Math.ceil(left / 60000)) });
  }, Math.round(p.limitMs * 0.8));
  if (t.unref) t.unref();
  return t;
}

const minutes = (ms) => Math.max(0, Math.round(ms / 60000));

// the counts of a running RAID (its own task list)
function raidProgress(raid) {
  const tasks = raid.tasks || [];
  const n = (pred) => tasks.filter(pred).length;
  const rec = raid.rec || {};
  const merge = rec.merge && rec.merge.status ? rec.merge.status : 'none';
  const waits = rec.status === 'forming' ? 'select' : merge === 'pending' ? 'merge' : null;
  return {
    kind: 'raid',
    stage: rec.status || 'planning', // planning · forming (PARTY SELECT) · running · reviewing · merging
    total: tasks.length,
    done: n((t) => t.status === 'completed'),
    failed: n((t) => t.status === 'failed' || t.status === 'blocked'),
    cancelled: n((t) => t.status === 'cancelled'),
    running: n((t) => t.status === 'dispatched'),
    waiting: n((t) => !TERMINAL.has(t.status) && t.status !== 'dispatched'),
    waits,
    elapsedMin: minutes(Date.now() - (rec.startedAt || Date.now())),
  };
}

// the counts of a running Swarm (its board as its events told it)
function swarmProgress(p) {
  const tasks = [...p.tasks.values()];
  const agents = [...p.agents.values()];
  const n = (pred) => tasks.filter(pred).length;
  return {
    kind: 'swarm',
    stage: p.over ? 'ending' : 'running',
    total: tasks.length,
    done: n((t) => t.status === 'done'),
    failed: n((t) => t.status === 'failed'),
    cancelled: n((t) => t.status === 'cancelled'),
    running: n((t) => t.status === 'claimed' || t.status === 'running'),
    waiting: n((t) => t.status === 'todo' || t.status === 'blocked'),
    agents: agents.length,
    working: agents.filter((a) => a.state === 'working').length,
    resting: agents.filter((a) => a.state === 'held').length,
    stalled: agents.filter((a) => a.state === 'stalled').length,
    ...(p.limitMs > 0 ? { leftMin: Math.max(0, Math.ceil((p.startedAt + p.limitMs - Date.now()) / 60000)), limitMin: Math.round(p.limitMs / 60000) } : {}),
    elapsedMin: minutes(Date.now() - p.startedAt),
  };
}

// the running PARTY of a session: { kind: raid | swarm, stage, total, done, failed, cancelled, running, waiting, … }
export function partyProgress(store, s, run) {
  if (!run || !s) return null;
  if (run.kind === 'orch') {
    const raid = store && store.orchestrator && typeof store.orchestrator.raidOf === 'function' ? store.orchestrator.raidOf(s.id) : null;
    return raid ? raidProgress(raid) : null;
  }
  if (run.kind === 'swarm' && run.party && run.party.kind === 'swarm') return swarmProgress(run.party);
  return null;
}

// the BOSS and choice cards the user answered in a turn (its events)
const answered = (events) => (Array.isArray(events) ? events.filter((e) => e.type === 'approval.resolved' || e.type === 'question.resolved').length : 0);

// party_read: the running PARTY in full (null: none runs). modelLabel(ref): a model's name
export function partyRead(store, s, run, modelLabel = (r) => r) {
  const progress = partyProgress(store, s, run);
  if (!progress) return null;
  const base = { kind: progress.kind, running: true, progress, bossAnswered: answered(run.events) };
  if (progress.kind === 'raid') {
    const raid = store.orchestrator.raidOf(s.id);
    const rec = raid.rec || {};
    return {
      ...base,
      run: raid.id,
      objective: short(rec.objective, 300),
      authority: ['', 'AUTO', 'DRAFT', 'MANUAL'][raid.authority] || String(raid.authority),
      tasks: (raid.tasks || []).map((t) => {
        const ref = (t.finalSlot || t.slot || {}).modelRef || null;
        return {
          id: t.id,
          title: short(t.title, 120),
          type: t.type,
          status: t.status,
          worker: ref ? modelLabel(ref) : null,
          attempts: (t.attempts || []).length,
          files: (t.files || []).slice(0, 12),
          ...(t.dependsOn && t.dependsOn.length ? { waitsFor: t.dependsOn.slice() } : {}),
          ...(t.verdict ? { review: t.verdict.success ? 'ok' : `not ok${t.verdict.reason ? `: ${short(t.verdict.reason, 160)}` : ''}` } : {}),
          ...(t.status === 'failed' && (t.failNote || t.summary) ? { why: short(t.failNote || t.summary, 200) } : {}),
        };
      }),
      merge: rec.merge && rec.merge.status ? rec.merge.status : 'none',
    };
  }
  const p = run.party;
  return {
    ...base,
    run: p.id,
    goal: p.goal,
    limits: p.limits,
    turns: p.turns,
    criteria: p.criteria,
    check: p.check || null,
    tasks: [...p.tasks.values()].map((t) => ({ id: t.id, title: t.title, status: t.status, owner: t.owner || null, ...(t.doneBy ? { doneBy: t.doneBy } : {}) })),
    agents: [...p.agents.values()].map((a) => ({ id: a.id, model: modelText(a.model), state: a.state, usage: a.pct == null ? null : `${a.pct}%`, near: !!a.near })),
    mergedFiles: p.mergedFiles,
  };
}

// a finished PARTY turn (its record: rec.orch, rec.swarm) → { kind, status, done, failed, left, total, merge, files,
// bossAnswered }, or null
export function partyEnd(rec) {
  if (!rec) return null;
  if (rec.orch) {
    const o = rec.orch;
    const tasks = Array.isArray(o.tasks) ? o.tasks : [];
    const done = tasks.filter((t) => t.status === 'completed' && (!t.verdict || t.verdict.success)).length;
    const failed = tasks.filter((t) => t.status === 'failed' || t.status === 'blocked' || (t.verdict && !t.verdict.success)).length;
    return { kind: 'raid', status: o.status || rec.outcome || '', done, failed, left: tasks.length - done - failed, total: tasks.length, merge: (o.merge && o.merge.status) || 'none', ...(o.merge && o.merge.n != null ? { files: o.merge.n } : {}), bossAnswered: answered(rec.events) };
  }
  if (rec.swarm) {
    const w = rec.swarm;
    const tally = w.tasks || {};
    const total = (tally.done || 0) + (tally.failed || 0) + (tally.left || 0);
    return { kind: 'swarm', status: w.status || rec.outcome || '', done: tally.done || 0, failed: tally.failed || 0, left: tally.left || 0, total, merge: (w.merge && w.merge.status) || 'none', ...(w.merge && w.merge.n != null ? { files: w.merge.n } : w.mergedFiles != null ? { files: w.mergedFiles } : {}), bossAnswered: answered(rec.events), limits: w.limits || null, turns: w.turns ?? null, limitReason: w.limitReason || null, verification: w.verification || null };
  }
  return null;
}

// the same in one line for the model: "RAID done: 3 of 4 tasks done, 1 failed · merge merged (12 files) · 2 BOSS answered"
export function partyEndLine(e) {
  if (!e) return '';
  const ck = e.verification && e.verification.check;
  const check = ck ? ` · check \`${short(ck.command, 60)}\` ${ck.ok ? 'passed' : ck.denied ? 'denied' : ck.refused ? 'not run' : ck.aborted ? 'stopped' : `FAILED (exit ${ck.code == null ? '?' : ck.code})`}` : '';
  return `${e.kind === 'raid' ? 'RAID' : 'SWARM'} ${e.status}${e.limitReason ? ` (${e.limitReason} limit)` : ''}: ${e.done} of ${e.total} task${e.total === 1 ? '' : 's'} done${e.failed ? `, ${e.failed} failed` : ''}${e.left ? `, ${e.left} left` : ''}${check} · merge ${e.merge}${e.files != null ? ` (${e.files} file${e.files === 1 ? '' : 's'})` : ''}${e.bossAnswered ? ` · ${e.bossAnswered} BOSS answered by the user` : ''}`;
}
