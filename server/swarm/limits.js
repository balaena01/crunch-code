export const SWARM_LIMIT_DEFAULTS = { timeLimitMin: 60, taskLimit: 30, turnLimit: 0 };

// Only the default task limit scales with the team. Zero turns means no limit.
export function swarmLimits(config, agents) {
  return {
    timeLimitMin: config.timeLimitMin,
    tasks: config.taskLimit === SWARM_LIMIT_DEFAULTS.taskLimit ? Math.max(config.taskLimit, agents * 3) : config.taskLimit,
    turns: config.turnLimit > 0 ? config.turnLimit : 0,
  };
}
