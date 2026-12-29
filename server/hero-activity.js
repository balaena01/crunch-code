import { SWARM_AGENT_SET, SWARM_MAX_AGENTS } from './swarm/names.js';

// A small addition to the existing session feed. Only read the active run and index rows,
// never the conversation, the event log or the session's current model selection.
const RECENT_TURNS = 3;
const AGENTS = SWARM_AGENT_SET;
const validRef = (ref) => typeof ref === 'string' && /^[a-z0-9][a-z0-9-]{0,31}\/[^\s\\*]{1,200}$/i.test(ref)
  && !/\/\/|\/\.\.?(\/|$)|:\/|[\x00-\x1f]/.test(ref);
const time = (at) => Number.isSafeInteger(at) && at > 0 && at <= 8640000000000000 ? at : null;
const positive = (n) => Number.isSafeInteger(n) && n > 0;

function liveAgents(rows, swarm, run) {
  if (!swarm || swarm.turn !== run || swarm.over || swarm.suspended || run.party?.over) return;
  for (const id of swarm.agents ? [...swarm.agents.keys()] : []) {
    const a = swarm.agents?.get?.(id);
    if (!a || a.id !== id || !validRef(a.model?.ref)) continue;
    // An approval blocks its owner only. Another member may still be working.
    const active = a.state === 'working' || a.pendingApprovals > 0;
    const at = time(active ? a.lastWokeAt : a.lastEventAt);
    if (!active && !at) continue;
    const inactive = ['error', 'held', 'stalled'].includes(a.state) ? a.state : 'idle';
    const state = a.pendingApprovals > 0 ? 'waiting' : active ? 'working' : inactive;
    rows.push({ ref: a.model.ref, agent: a.id, state, at, ...(positive(a.turnN) ? { turns: a.turnN } : {}) });
  }
}

function finished(rows, turn) {
  const at = time(turn.endedAt);
  if (!at || turn.kind === 'orch' || turn.orch || turn.stats?.raid) return;
  // A recovered journal without a kind could also be an interrupted RAID.
  if (turn.outcome === 'interrupted' && !turn.kind && !turn.swarm) return;
  const state = turn.outcome === 'error' ? 'error' : turn.outcome === 'aborted' || turn.outcome === 'interrupted' ? 'stopped' : 'ended';
  if (turn.kind === 'swarm' || 'swarm' in turn) {
    // The parent model need not have run. A configured agent can also have sat out the entire run.
    const agents = turn.swarm?.agents;
    if (!Array.isArray(agents)) return;
    const seen = new Set();
    for (const a of agents.slice(0, SWARM_MAX_AGENTS)) {
      if (!AGENTS.has(a?.id) || seen.has(a.id) || !validRef(a.model?.ref) || !positive(a.turns)) continue;
      seen.add(a.id);
      rows.push({ ref: a.model.ref, agent: a.id, state, at, turns: a.turns, groupEnd: true });
    }
  } else if ((!turn.kind || turn.kind === 'turn') && validRef(turn.model?.ref)) {
    const tools = turn.stats?.tools;
    const reply = state === 'ended' && turn.stats?.tokOut > 0;
    rows.push({ ref: turn.model.ref, state: reply ? 'reply' : state, at, ...(positive(tools) ? { tools } : {}) });
  }
}

export function heroWork(s, run, state, swarmHost) {
  if (s.archived || (s.kind && s.kind !== 'chat' && s.kind !== 'gm')) return;
  const rows = [];
  if (run?.kind === 'swarm') liveAgents(rows, swarmHost?.swarmOf?.(s.id), run);
  else if (run?.kind === 'turn' && !run.raid && validRef(run.model?.ref)) {
    rows.push({ ref: run.model.ref, state: state === 'blocked' ? 'waiting' : 'working', at: time(run.startedAt) });
  }
  const seen = new Set([run?.turnId]);
  for (let i = s.turns.length - 1; i >= Math.max(0, s.turns.length - RECENT_TURNS); i--) {
    const turn = s.turns[i];
    if (!turn?.id || seen.has(turn.id)) continue;
    seen.add(turn.id);
    finished(rows, turn);
  }
  return rows.length ? rows : undefined;
}
