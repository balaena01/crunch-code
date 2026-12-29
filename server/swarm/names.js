// The Swarm's agent ids: one letter A..Z, then two letters AA..CV (100 agents at most). A leaf module: it
// imports nothing, so every part of the Swarm and of the server takes its ids from here without a cycle.
export const SWARM_MIN_AGENTS = 2;
export const SWARM_MAX_AGENTS = 100;

// the id of the agent at this place (0 is the leader's): 0..25 → A..Z, 26..51 → AA..AZ, 52..77 → BA..BZ,
// 78..99 → CA..CV; anything else is null
export function swarmAgentId(index) {
  if (!Number.isInteger(index) || index < 0 || index >= SWARM_MAX_AGENTS) return null;
  return index < 26
    ? String.fromCharCode(65 + index)
    : String.fromCharCode(65 + Math.floor(index / 26) - 1) + String.fromCharCode(65 + (index % 26));
}

export const SWARM_AGENT_NAMES = Object.freeze(Array.from({ length: SWARM_MAX_AGENTS }, (_, i) => swarmAgentId(i)));
export const SWARM_AGENT_SET = new Set(SWARM_AGENT_NAMES);
export const SWARM_AGENT_RE = /^(?:[A-Z]|[A-B][A-Z]|C[A-V])$/;
export const isSwarmAgentId = (s) => typeof s === 'string' && SWARM_AGENT_SET.has(s);
