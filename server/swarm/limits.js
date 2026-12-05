export const SWARM_LIMIT_DEFAULTS = { timeLimitMin: 60, taskLimit: 30, turnLimit: 0 };

// A zero turn setting follows the actual number of agents for this run.
export function swarmLimits(config, agents) {
  return { timeLimitMin: config.timeLimitMin, tasks: config.taskLimit, turns: config.turnLimit || agents * 20 };
}
