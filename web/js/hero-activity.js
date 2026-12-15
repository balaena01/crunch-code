// Rebuild from the hub's current snapshot, never accumulate deliveries from its event stream.
// One chat / GM turn or one SWARM member occupies one slot, even with several open approvals.
const RECENT = 3;
const newest = (a, b) => b.at - a.at || a.seq - b.seq;

export function modelActivity(sessions, roster) {
  const byModel = new Map();
  for (const s of sessions) {
    if (s.archived || !s.heroWork?.length) continue;
    for (const work of s.heroWork) {
      const { ref, agent, state, at, tools, turns, groupEnd } = work;
      if (roster && !roster.has(ref)) continue;
      const kind = agent ? 'swarm' : s.kind === 'gm' ? 'gm' : 'chat';
      const item = { kind, seq: s.seq, agent, state, at, tools, turns, groupEnd };
      let group = byModel.get(ref);
      if (!group) {
        group = { working: 0, waiting: 0, active: [], recent: [] };
        byModel.set(ref, group);
      }
      if (state === 'working' || state === 'waiting') {
        group[state]++;
        if (!agent && state === 'working' && ['think', 'write', 'tool', 'prefill'].includes(s.phase)) item.phase = s.phase;
        group.active.push(item);
      } else {
        group.recent.push(item);
        group.recent.sort(newest);
        if (group.recent.length > RECENT) group.recent.pop();
      }
    }
  }
  for (const group of byModel.values()) {
    group.active.sort((a, b) => Number(b.state === 'waiting') - Number(a.state === 'waiting') || newest(a, b));
  }
  return byModel;
}
